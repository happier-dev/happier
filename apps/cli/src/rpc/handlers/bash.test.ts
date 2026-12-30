import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import * as processBoundary from '@happier-dev/cli-common/process';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it, vi } from 'vitest';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';

import { registerBashHandler as registerProductionBashHandler } from './bash';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';

// The Home identity/current admission are the transport boundary; the handler,
// selector, OS subprocess and process custody stay real.
const ownerContext = (): RpcHandlerContext => ({ signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });
const registerBashHandler: typeof registerProductionBashHandler = (registrar, cwd, opts) =>
    registerProductionBashHandler(registrar, cwd, { resolveHostHomeServerIdentityId: async () => 'home', ...opts });

function createRegistrar() {
    const handlers = new Map<string, (payload: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
    return {
        handlers,
        registrar: {
            registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
                handlers.set(method, async (payload, context) => handler(payload as TRequest, { ...ownerContext(), ...context }));
            },
        },
    };
}

/** A marker with no shell metacharacters, so `sh -c` parses the probe commands verbatim. */
const SHELL_MARKER = 'FOREGROUND-5199';

/**
 * Settle-or-give-up, so a handler that never answers fails with a readable assertion rather than
 * a bare vitest timeout (which under this machine's load is not a distinguishable signal).
 */
async function settleWithin<T>(
    pending: Promise<T>,
    capMs: number,
): Promise<{ kind: 'settled'; value: T } | { kind: 'still-waiting' }> {
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<{ kind: 'still-waiting' }>((resolve) => {
        capTimer = setTimeout(() => resolve({ kind: 'still-waiting' }), capMs);
    });
    try {
        return await Promise.race([
            pending.then((value) => ({ kind: 'settled' as const, value })),
            cap,
        ]);
    } finally {
        if (capTimer) clearTimeout(capTimer);
    }
}

describe('registerBashHandler', () => {
    it('logs that a command was requested and its length, never its text or its failure message', async () => {
        const { logger } = await import('@/ui/logger');
        const logged: unknown[][] = [];
        const spy = vi.spyOn(logger, 'debug').mockImplementation((...args: unknown[]) => { logged.push(args); });
        try {
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const secret = 'hunter2-api-token-value';
            const ok = await handlers.get(RPC_METHODS.BASH)!({ command: `printf ${secret} >/dev/null` }, ownerContext());
            expect(ok).toMatchObject({ success: true });
            const failed = await handlers.get(RPC_METHODS.BASH)!({ command: `echo ${secret} >&2; exit 3` }, ownerContext());
            expect(failed).toMatchObject({ success: false, exitCode: 3 });
            expect(JSON.stringify(logged)).not.toContain(secret);
            expect(logged.some(args => JSON.stringify(args).includes('commandLength'))).toBe(true);
        } finally { spy.mockRestore(); }
    });

    it.each(['', '{"value":"$(printf injected); 😀\\nnext line"}'])('delivers literal stdin bytes and EOF through argv capture (%j)', async stdin => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const controller = new AbortController();
        let response: unknown;
        const pending = handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', "process.stdin.pipe(process.stdout)"], stdin, timeout: 0,
        }, { ...ownerContext(), signal: controller.signal }).then(value => { response = value; });
        try {
            await vi.waitFor(() => expect(response).toMatchObject({ success: true, exitCode: 0, stdout: stdin, stderr: '' }));
        } finally { controller.abort(); await pending; }
    });

    it('runs concurrent hosted Session RPC commands with their environment and explicit overrides', async () => {
        const directories = await Promise.all(['first', 'second'].map(name => mkdtemp(join(tmpdir(), 'happier-bash-' + name + '-'))));
        try {
            await Promise.all(directories.map((cwd, index) => runAddedHostedSession({
                environment: { ...process.env, HAPPIER_SCOPE_FIXTURE: 'session-' + index },
                workingDirectory: cwd, end() {},
            }, async () => {
                const { handlers, registrar } = createRegistrar();
                registerBashHandler(registrar, cwd);
                for (const explicit of [undefined, 'request-override']) {
                    const result = await handlers.get(RPC_METHODS.BASH)!({ timeout: 0,
                        argv: [process.execPath, '-e', "process.stdout.write(JSON.stringify({value:process.env.HAPPIER_SCOPE_FIXTURE,cwd:process.cwd()}))"],
                        ...(explicit ? { env: { HAPPIER_SCOPE_FIXTURE: explicit } } : {}),
                    });
                    expect(result).toMatchObject({ success: true,
                        stdout: JSON.stringify({ value: explicit ?? 'session-' + index, cwd: await realpath(cwd) }) });
                }
            })));
        } finally { await Promise.all(directories.map(cwd => rm(cwd, { recursive: true, force: true }))); }
    });

    it('admits ordinary owner automation while refusing Agent and unsupported member raw execution', async () => {
        // Only the current Home proof is substituted; ingress, identity selection,
        // production registration and the subprocess all remain real.
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain', logger: () => {},
            authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'machine',
                resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'installation',
                resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => true }) });
        registerProductionBashHandler(rpc, process.cwd(), { resolveHostHomeServerIdentityId: async () => 'home' });
        const directory = await mkdtemp(join(tmpdir(), 'happier-bash-owner-'));
        const command = (marker: string) => ({ argv: [process.execPath, '-e',
            "require('node:fs').writeFileSync(process.argv[1], 'executed'); process.stdout.write('ordinary-owner-command')", marker], timeout: 0 });
        const request = { method: `machine:${RPC_METHODS.BASH}`, params: command(join(directory, 'owner')),
            machineAdmission: ownerContext().machineAdmission, callerAuthority: 'account_automation' as const };
        try {
            expect(await rpc.handleRequest(request)).toMatchObject({ success: true, stdout: 'ordinary-owner-command' });
            expect(await readFile(join(directory, 'owner'), 'utf8')).toBe('executed');
            expect(await rpc.handleRequest({ ...request, params: command(join(directory, 'agent')), sessionActionOrigin: {
                v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
                callerPermissionMode: 'default', sourceTurnId: 'agent-turn', requestId: 'agent-request' } }))
                .toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
            expect(await rpc.handleRequest({ ...request, params: command(join(directory, 'member')),
                machineAdmission: { ...ownerContext().machineAdmission!, actorAccountId: 'member', role: 'use' } }))
                .toMatchObject({ errorCode: 'agent_isolation_unavailable' });
            await expect(readFile(join(directory, 'agent'))).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(directory, 'member'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('runs admitted custodian Agent commands on the daemon when Machine isolation is disabled', async () => {
        const { handlers, registrar } = createRegistrar();
        const placement = { readAgentIsolation: () => ({ enabled: false }) };
        registerBashHandler(registrar, process.cwd(), { ...placement });
        const context: RpcHandlerContext = { ...ownerContext(), callerAuthority: 'account_automation',
            localActionContext: { authority: 'account_automation' },
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
                callerPermissionMode: 'default', sourceTurnId: 'agent-turn', requestId: 'agent-request' } };
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', "process.stdout.write('custodian-agent-effect')"], timeout: 0,
        }, context)).resolves.toMatchObject({ success: true, stdout: 'custodian-agent-effect', exitCode: 0 });
    });

    it.each([
        { role: 'manage', enabled: false, runs: true }, { role: 'use', enabled: false, runs: false }, { role: 'manage', enabled: true, runs: false },
    ] as const)("runs a guest's Agent command as the Machine's own user only with Manage and no separate users ($role, $enabled)", async ({ role, enabled, runs }) => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar, process.cwd(), { readAgentIsolation: () => ({ enabled }) });
        const context: RpcHandlerContext = { ...ownerContext(), callerAuthority: 'account_automation',
            localActionContext: { authority: 'account_automation' },
            machineAdmission: { ...ownerContext().machineAdmission!, actorAccountId: 'member', role },
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
                callerPermissionMode: 'default', sourceTurnId: 'agent-turn', requestId: 'agent-request' } };
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', "process.stdout.write('guest-agent-effect')"], timeout: 0,
        }, context)).resolves.toMatchObject(runs ? { success: true, stdout: 'guest-agent-effect' }
            : { success: false, errorCode: 'agent_isolation_unavailable' });
    });

    it('preserves cancellation while owner Home admission is pending', async () => {
        const { handlers, registrar } = createRegistrar();
        const controller = new AbortController();
        registerBashHandler(registrar, process.cwd(), { resolveHostHomeServerIdentityId: async () => {
            controller.abort(); return 'home';
        } });
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv: [process.execPath, '-e', "process.stdout.write('effect')"], timeout: 0 },
            { ...ownerContext(), signal: controller.signal }))
            .resolves.toMatchObject({ success: false, error: 'Command cancelled' });
    });
    it('does not let a retained Action binding replace the installed Home identity', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar, process.cwd());
        const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-host-stamp', binding: {
            serverIdentityId: 'different-home', accountId: 'owner', custodianAccountId: 'owner',
            authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            machineId: 'machine', installationId: 'installation', actionId: 'machines.agentIsolation.preview', requestId: 'fixture',
            requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv: [process.execPath, '-e', "process.stdout.write('effect')"], timeout: 0 },
            { ...ownerContext(), callerInputAuthorization }))
            .resolves.toMatchObject({ success: false, errorCode: 'agent_isolation_unavailable' });
    });
    it.each(['use', 'manage'] as const)('keeps Use protected and admits Manage raw execution without native capture (%s)', async role => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar, process.cwd());
        const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine',
                installationId: 'installation', role, encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true };
        for (const request of [{ argv: [process.execPath, '-e', "process.stdout.write('effect')"], timeout: 0 },
            { command: `"${process.execPath}" -e "process.stdout.write('effect')"`, cwd: '/', timeout: 0 }]) {
            await expect(handlers.get(RPC_METHODS.BASH)!(request, context))
                .resolves.toMatchObject(role === 'manage' ? { success: true, stdout: 'effect', exitCode: 0 }
                    : { success: false, errorCode: 'agent_isolation_unavailable' });
        }
    });
    it('denies Agent-origin raw commands even through an admitted Action while preserving person commands', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const request = { argv: [process.execPath, '-e', "process.stdout.write('raw-custodian-effect')"], timeout: 0 };
        const signal = new AbortController().signal;
        const automation: RpcHandlerContext = { signal, callerAuthority: 'account_automation',
            localActionContext: { authority: 'account_automation' },
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
                callerPermissionMode: 'default', sourceTurnId: 'agent-turn', requestId: 'agent-request' } };
        await expect(handlers.get(RPC_METHODS.BASH)!(request, automation))
            .resolves.toMatchObject({ success: false, errorCode: 'agent_isolation_unavailable' });
        await expect(handlers.get(RPC_METHODS.BASH)!(request, { signal, callerAuthority: 'present_user' }))
            .resolves.toMatchObject({ success: true, stdout: 'raw-custodian-effect' });
    });

    it.each(['argv', 'shell'] as const)('refuses fresh %s work before native execution while the canonical daemon drain is closed', async mode => {
        const { handlers, registrar } = createRegistrar();
        const admissionDrain = createDaemonAdmissionDrain();
        const executionBudgetRegistry = new ExecutionBudgetRegistry();
        registerBashHandler(registrar as never, process.cwd(), { executionBudgetRegistry, admissionDrain });
        const directory = await mkdtemp(join(tmpdir(), 'happier-bash-admission-'));
        const context = ownerContext();
        const invoke = (marker: string) => {
            const script = "require('node:fs').writeFileSync(process.argv[1], 'executed')";
            return handlers.get(RPC_METHODS.BASH)!({ ...(mode === 'argv'
                ? { argv: [process.execPath, '-e', script, marker] }
                : { command: `"${process.execPath}" -e "${script}" "${marker}"` }), timeout: 0 }, context);
        };
        try {
            const initial = join(directory, 'initial');
            await expect(invoke(initial)).resolves.toMatchObject({ success: true });
            expect(await readFile(initial, 'utf8')).toBe('executed');
            admissionDrain.beginUnusedStopDrain();
            const refused = join(directory, 'refused');
            await expect(invoke(refused)).resolves.toMatchObject({ success: false });
            await expect(readFile(refused)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(executionBudgetRegistry.getLiveWorkProducer().read()).toEqual({ coverage: 'complete', items: [] });
            admissionDrain.resumeUnusedStop();
            const resumed = join(directory, 'resumed');
            await expect(invoke(resumed)).resolves.toMatchObject({ success: true });
            expect(await readFile(resumed, 'utf8')).toBe('executed');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('runs the complete quoted command through the native default shell', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const command = `"${process.execPath}" -e "process.stdout.write(process.argv[1])" "price page"`;
        await expect(handlers.get(RPC_METHODS.BASH)!({ command, timeout: 0 }, ownerContext()))
            .resolves.toMatchObject({ success: true, exitCode: 0, stdout: 'price page' });
    });

    it('hands the complete command to the OS shell when selecting Windows', async () => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
        // The worker has no Windows shell. Capture its planned launch at the native process boundary.
        const launch = vi.spyOn(processBoundary, 'execFileWithDeadline').mockResolvedValue({ stdout: '', stderr: '' });
        try {
            Object.defineProperty(process, 'platform', { value: 'win32' });
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const command = 'npm run bench -- --json --suite "price page"';
            await expect(handlers.get(RPC_METHODS.BASH)!({ command, timeout: 0 }, ownerContext()))
                .resolves.toMatchObject({ success: true });
            expect(launch).toHaveBeenCalledWith(command, [], expect.objectContaining({ shell: true }));
        } finally {
            launch.mockRestore();
            Object.defineProperty(process, 'platform', platformDescriptor);
        }
    });
    it.each(['native', 'windows'] as const)('applies explicit environment values with %s key identity through a real process', async mode => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
        const nativePlatform = process.platform;
        vi.stubEnv('HAPPIER_COMMAND_VALUE', 'ambient');
        try {
            // Platform selection is an OS boundary. Process execution/capture,
            // environment merging and the RPC handler remain real.
            if (mode === 'windows') Object.defineProperty(process, 'platform', { value: 'win32' });
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const response = await handlers.get(RPC_METHODS.BASH)!({
                argv: [process.execPath, '-e', "const keys = Object.keys(process.env).filter(k => k.toUpperCase() === 'HAPPIER_COMMAND_VALUE'); process.stdout.write(JSON.stringify({ values: keys.map(k => process.env[k]).sort(), authoredToken: process.env.HAPPIER_TOKEN }));"],
                env: { happier_command_value: 'explicit', HAPPIER_TOKEN: 'authored-test-value' }, timeout: 0,
            });
            expect(response).toMatchObject({ success: true, exitCode: 0,
                stdout: JSON.stringify({ values: mode === 'windows' || nativePlatform === 'win32' ? ['explicit'] : ['ambient', 'explicit'],
                    authoredToken: 'authored-test-value' }) });
        } finally {
            Object.defineProperty(process, 'platform', platformDescriptor);
            vi.unstubAllEnvs();
        }
    });
    it.each(['valid', 'missing', 'malformed', 'truncated', 'failed', 'accepted-nonzero', 'without-repository', 'without-commit', 'ordinary'] as const)(
        'settles a %s report independently from the worker process exit', async (scenario) => {
            const directory = await mkdtemp(join(tmpdir(), 'happier-bash-report-'));
            try {
                const { handlers, registrar } = createRegistrar();
                registerBashHandler(registrar as never, directory);
                if (scenario !== 'without-repository') runScmExecutable(directory, 'git', ['init', '--quiet']);
                if (scenario !== 'without-repository' && scenario !== 'without-commit') {
                    runScmExecutable(directory, 'git', ['-c', 'user.name=Report test', '-c', 'user.email=report@example.test',
                        'commit', '--quiet', '--allow-empty', '-m', 'report']);
                }
                const reading = {
                    kind: 'value', measure: 'failures', unit: 'requests', subject: 'checkout',
                    period: { from: 100, to: 200 },
                    value: 7, coverage: 'complete',
                };
                const contents = scenario === 'missing' ? '' : scenario === 'malformed' ? '{invalid'
                    : scenario === 'truncated' ? ' '.repeat(2048) + JSON.stringify(reading) : JSON.stringify(reading);
                const exitCode = scenario === 'failed' || scenario === 'accepted-nonzero' ? 7 : 0;
                const output = await handlers.get(RPC_METHODS.BASH)!({
                    argv: [process.execPath, '-e', `process.stdout.write(${JSON.stringify(contents)}); process.exitCode = ${exitCode};`],
                    outputTailMaxBytes: 512,
                    ...(scenario === 'accepted-nonzero' ? { successExitCodes: [7] } : {}),
                    ...(scenario === 'ordinary' ? {} : { report: { kind: 'reading' } }),
                });
                expect(output).toMatchObject({ success: exitCode === 0, exitCode });
                if (scenario === 'ordinary') {
                    expect(output).not.toHaveProperty('report');
                } else {
                    const reasons = { missing: 'missing_report', malformed: 'malformed_report', truncated: 'truncated_report',
                        failed: 'command_failed' };
                    expect(output).toMatchObject({ report: { runner: 'machine',
                        reading: scenario in reasons
                            ? { kind: 'unavailable', reason: reasons[scenario as keyof typeof reasons] } : reading } });
                    if (scenario === 'without-repository' || scenario === 'without-commit') {
                        expect(output).not.toHaveProperty('report.revision');
                    } else {
                        expect(output).toHaveProperty('report.revision', runScmExecutable(directory, 'git', ['rev-parse', 'HEAD']));
                    }
                }
            } finally { await rm(directory, { recursive: true, force: true }); }
        },
    );
    it.each([0, 7])('retains explicitly requested output suffixes without changing command exit %s', async exitCode => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const outputTailMaxBytes = 128;
        const output = await handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', `process.stdout.write('old-out:' + '😀'.repeat(1024) + ':stdout-end😀'); process.stderr.write('old-error:' + 'é'.repeat(1024) + ':stderr-end😀'); process.exitCode = ${exitCode};`],
            outputTailMaxBytes,
        });
        expect(output).toMatchObject({ success: exitCode === 0, exitCode, stdoutTruncated: true, stderrTruncated: true });
        const stdout: unknown = Reflect.get(output as object, 'stdout');
        const stderr: unknown = Reflect.get(output as object, 'stderr');
        if (typeof stdout !== 'string' || typeof stderr !== 'string') throw new Error('Expected command output strings');
        expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(outputTailMaxBytes);
        expect(Buffer.byteLength(stderr)).toBeLessThanOrEqual(outputTailMaxBytes);
        expect(stdout.endsWith(':stdout-end😀')).toBe(true);
        expect(stderr.endsWith(':stderr-end😀')).toBe(true);
    });
    it('passes env values verbatim into argv execution while retaining the machine environment', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const value = 'quoted "value"; $(printf injected) & <literal>\nnext line';
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', 'process.stdout.write(JSON.stringify({ value: process.env.HB_COMMAND_VALUE, path: process.env.PATH }))'],
            env: { HB_COMMAND_VALUE: value },
        })).resolves.toMatchObject({
            success: true,
            stdout: JSON.stringify({ value, path: process.env.PATH }),
        });
    });

    it.skipIf(process.platform === 'win32')('runs fixed shell text in the selected workspace and retains env values and failed output', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const workspace = await realpath(tmpdir());
        const value = '$(printf injected); "quoted" & <literal>\nnext line';
        await expect(handlers.get(RPC_METHODS.BASH)!({
            command: 'printf "%s" "$HB_COMMAND_VALUE"; printf "%s" "$PWD" >&2; exit 7',
            env: { HB_COMMAND_VALUE: value },
            cwd: workspace,
            timeout: 0,
        })).resolves.toMatchObject({ success: false, stdout: value, stderr: workspace, exitCode: 7 });
    });

    it.each(['argv', 'shell'] as const)('cancels running %s work through the RPC signal and retains partial output', async (mode) => {
        const { handlers, registrar } = createRegistrar();
        const executionBudgetRegistry = new ExecutionBudgetRegistry();
        registerBashHandler(registrar as never, process.cwd(), { executionBudgetRegistry });
        const directory = await mkdtemp(join(tmpdir(), 'happier-bash-cancel-'));
        const marker = join(directory, 'started');
        const controller = new AbortController();
        const script = "process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write('partial'); require('node:fs').writeFileSync(process.argv[1], 'ready'); setTimeout(() => {}, 2000); })";
        const pending = handlers.get(RPC_METHODS.BASH)!({
            ...(mode === 'argv'
                ? { argv: [process.execPath, '-e', script, marker] }
                : { command: `"${process.execPath}" -e "${script}" "${marker}"` }),
            stdin: '{"phase":"before"}', timeout: 0,
        }, { ...ownerContext(), signal: controller.signal });
        try {
            await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('ready'));
            expect(executionBudgetRegistry.getLiveWorkProducer().read()).toMatchObject({ coverage: 'complete', items: [{
                category: 'finite', attribution: { kind: 'unknown' }, state: 'active',
            }] });
            controller.abort();
            await expect(pending).resolves.toMatchObject({ success: false, stdout: 'partial', error: 'Command cancelled' });
            expect(executionBudgetRegistry.getLiveWorkProducer().read()).toEqual({ coverage: 'complete', items: [] });
        } finally {
            controller.abort();
            await pending;
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform === 'win32')('retains command custody after abort signalling until the real process exits', async () => {
        const { handlers, registrar } = createRegistrar();
        const executionBudgetRegistry = new ExecutionBudgetRegistry();
        registerBashHandler(registrar as never, process.cwd(), { executionBudgetRegistry });
        const directory = await mkdtemp(join(tmpdir(), 'happier-bash-custody-'));
        const ready = join(directory, 'ready');
        const stopping = join(directory, 'stopping');
        const release = join(directory, 'release');
        const controller = new AbortController();
        let pending: Promise<unknown> | undefined;
        try {
            // A real native child deliberately delays SIGTERM settlement. The
            // filesystem markers characterize its OS lifetime without mocking exec.
            const script = "const fs = require('node:fs'); process.on('SIGTERM', () => fs.writeFileSync(process.argv[2], 'stopping')); fs.writeFileSync(process.argv[1], 'ready'); setInterval(() => { if (fs.existsSync(process.argv[3])) process.exit(0); }, 10);";
            pending = handlers.get(RPC_METHODS.BASH)!({ argv: [process.execPath, '-e', script, ready, stopping, release], timeout: 0 }, { signal: controller.signal });
            await vi.waitFor(async () => expect(await readFile(ready, 'utf8')).toBe('ready'));
            controller.abort();
            await vi.waitFor(async () => expect(await readFile(stopping, 'utf8')).toBe('stopping'));
            expect(executionBudgetRegistry.getLiveWorkProducer().read()).toMatchObject({ items: [{ category: 'finite', state: 'active' }] });
            await writeFile(release, 'release');
            await expect(pending).resolves.toMatchObject({ success: false, error: 'Command cancelled' });
            expect(executionBudgetRegistry.getLiveWorkProducer().read()).toEqual({ coverage: 'complete', items: [] });
        } finally {
            controller.abort();
            await writeFile(release, 'release');
            await pending;
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('lets explicit zero delegate the command lifetime to the caller', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const directory = await mkdtemp(join(tmpdir(), 'happier-bash-lifetime-'));
        const marker = join(directory, 'started');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const pending = handlers.get(RPC_METHODS.BASH)!({
                argv: [process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1], "ready"); setTimeout(() => process.stdout.write("finished"), 500)', marker],
                timeout: 0,
            });
            await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('ready'));
            await vi.advanceTimersByTimeAsync(30_001);
            await expect(pending).resolves.toMatchObject({ success: true, stdout: 'finished', exitCode: 0 });
        } finally {
            vi.useRealTimers();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('preserves shell output beyond the buffered-execution default', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const output = 'x'.repeat(1_200_000);
        const result = await handlers.get(RPC_METHODS.BASH)!({
            command: `"${process.execPath}" -e "process.stdout.write('x'.repeat(${output.length}))"`,
            timeout: 0,
        }) as { success: boolean; stdout: string; stderr: string; exitCode: number };
        expect(result.success).toBe(true);
        expect(result.exitCode).toBe(0);
        expect(result.stdout.length).toBe(output.length);
        expect(result.stderr).toBe('');
    });

    it.skipIf(process.platform === 'win32')('honors an explicit filesystem-root workspace while retaining the detection sentinel', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, await realpath(tmpdir()));
        const argv = [process.execPath, '-e', 'process.stdout.write(process.cwd())'];
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv, cwd: '/', cwdMode: 'explicit' }))
            .resolves.toMatchObject({ success: true, stdout: '/' });
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv, cwd: '/' }))
            .resolves.toMatchObject({ success: true, stdout: await realpath(process.cwd()) });
    });

    it('runs argv payloads without going through the default shell', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const handler = handlers.get(RPC_METHODS.BASH);
        expect(handler).toBeDefined();

        const argument = 'C:/repo/feature branch; $(shell-input)';
        await expect(handler!({
            argv: [process.execPath, '-e', 'process.stdout.write(process.argv[1])', argument],
            cwd: process.cwd(),
        })).resolves.toEqual({
            success: true,
            stdout: argument,
            stderr: '',
            exitCode: 0,
        });
    });

    it('allows cwd outside the default directory under the os-user filesystem policy', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, '/work/default', { accessPolicy: { kind: 'osUser' } });
        const handler = handlers.get(RPC_METHODS.BASH);
        expect(handler).toBeDefined();

        const outsideDirectory = await realpath(tmpdir());
        await expect(handler!({ argv: [process.execPath, '-e', 'process.stdout.write(process.cwd())'], cwd: outsideDirectory })).resolves.toMatchObject({
            success: true,
            stdout: outsideDirectory,
        });
    });
    // A shell RPC whose caller backgrounds a process is normal, expected use — and `sh` forks for
    // anything that is not a single exec-replaceable command, so the survivor holding the stdout
    // pipe is the common shape, not an exotic one. The handler owes the caller the FOREGROUND
    // command's output and status; it does not owe them a wait on a pipe a `sleep` inherited.
    it.skipIf(process.platform === 'win32')(
        'answers as soon as the command exits, even when the command left a process holding its output pipe',
        async () => {
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const handler = handlers.get(RPC_METHODS.BASH)!;

            const outcome = await settleWithin(
                handler({ command: `echo ${SHELL_MARKER}; sleep 20 & exit 0`, cwd: process.cwd() }),
                3_000,
            );

            expect(outcome.kind).toBe('settled');
            expect((outcome as { value: { success: boolean; stdout: string } }).value).toMatchObject({
                success: true,
                exitCode: 0,
            });
            // Never an empty "success": the command ran and this is what it printed.
            expect((outcome as { value: { stdout: string } }).value.stdout).toContain(SHELL_MARKER);
        },
    );

    it.skipIf(process.platform === 'win32')(
        'reports a genuinely hung command as timed out instead of waiting on the pipe its survivor holds',
        async () => {
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const handler = handlers.get(RPC_METHODS.BASH)!;

            const outcome = await settleWithin(
                handler({ command: `echo ${SHELL_MARKER}; sleep 20 & sleep 20`, cwd: process.cwd(), timeout: 500 }),
                3_000,
            );

            expect(outcome.kind).toBe('settled');
            expect((outcome as { value: { success: boolean; error?: string } }).value).toMatchObject({
                success: false,
                error: 'Command timed out',
            });
            // The timeout keeps what the command had already printed rather than reporting nothing.
            expect((outcome as { value: { stdout: string } }).value.stdout).toContain(SHELL_MARKER);
        },
    );

    it.skipIf(process.platform === 'win32')(
        'answers an argv payload when the command exits, not when a process it left running releases the pipe',
        async () => {
            const { handlers, registrar } = createRegistrar();
            registerBashHandler(registrar as never, process.cwd());
            const handler = handlers.get(RPC_METHODS.BASH)!;

            const outcome = await settleWithin(
                handler({
                    argv: ['sh', '-c', `echo ${SHELL_MARKER}; sleep 20 & exit 0`],
                    cwd: process.cwd(),
                    timeout: 1_000,
                }),
                3_000,
            );

            // Waiting on the survivor's pipe made this worse than slow: past its own budget the
            // argv path reported `success: false, error: 'Command timed out'` for a command that
            // exited 0 in ten milliseconds — a false FAILURE, the mirror of the false success.
            expect(outcome.kind).toBe('settled');
            expect((outcome as { value: { success: boolean } }).value).toMatchObject({
                success: true,
                exitCode: 0,
            });
            expect((outcome as { value: { stdout: string } }).value.stdout).toContain(SHELL_MARKER);
        },
    );

    it.skipIf(process.platform === 'win32')('preserves successful argv output when the host event loop stalls past its deadline', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const pending = handlers.get(RPC_METHODS.BASH)!({ argv: ['/bin/echo', SHELL_MARKER], timeout: 200 });
        const until = Date.now() + 1_500;
        while (Date.now() < until) { /* Reproduce a stalled daemon timers phase. */ }
        await expect(pending).resolves.toMatchObject({ success: true, exitCode: 0, stdout: `${SHELL_MARKER}\n` });
    });

    it('preserves argv output larger than the buffered-execution default', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        const output = 'x'.repeat(1_200_000);
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', `process.stdout.write('x'.repeat(${output.length}))`],
        })).resolves.toEqual({ success: true, stdout: output, stderr: '', exitCode: 0 });
    });

    it.each(['', 'refused'])('preserves a completed argv failure and its partial output (stderr: %s)', async (stderr) => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: [process.execPath, '-e', `process.stdout.write('partial'); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = 7;`],
        })).resolves.toEqual({ success: false, stdout: 'partial', stderr: stderr || 'Command failed', exitCode: 7, error: stderr || 'Command failed' });
    });

    it('reports an invalid executable without fabricating a process exit', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv: [''] })).resolves.toMatchObject({ success: false, exitCode: -1 });
    });

    it('reports an executable that cannot be spawned as a failure', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        await expect(handlers.get(RPC_METHODS.BASH)!({ argv: ['happier-missing-executable-fixture'] })).resolves.toMatchObject({ success: false, stdout: '', exitCode: -1 });
    });

    it.skipIf(process.platform === 'win32')('reports argv deadline interruption even when the command traps SIGTERM and exits zero', async () => {
        const { handlers, registrar } = createRegistrar();
        registerBashHandler(registrar as never, process.cwd());
        await expect(handlers.get(RPC_METHODS.BASH)!({
            argv: ['/bin/sh', '-c', 'trap "exit 0" TERM; echo started; while :; do sleep 0.1; done'],
            timeout: 250,
        })).resolves.toMatchObject({ success: false, stdout: 'started\n', exitCode: 0, error: 'Command timed out' });
    });
});
