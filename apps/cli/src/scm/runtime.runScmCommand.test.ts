import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { createGitScmBackendRuntimeRegistration } from '../../../../packages/plugins/scm-git/src/backend';
import { createRegisteredScmBackendAdapter } from './pluginBackends/registeredScmBackendAdapter';
import { runWithAdmittedScmRequesterCredentials } from './accountScope';
import { runWithScmCommandOperation } from './commandOperation';

import {
    resolveTildePath, createHostScmCommandRunner, probeScmExecutableAvailable as probeCanonicalScmExecutableAvailable,
    createScmCommandRunnerFromExecService, runScmCommand as runCanonicalScmCommand, runWithScmCommandRunner,
} from './runtime';

function initRepo(cwd: string): void {
    execFileSync('git', ['init'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd, stdio: 'pipe' });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    execFileSync('git', ['add', 'a.txt'], { cwd, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd, stdio: 'pipe' });
}

describe.each(['direct', 'delegated Exec'] as const)('SCM process contracts (%s)', mode => {
const runner = mode === 'direct' ? undefined : createHostScmCommandRunner({
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [] }) },
    isCurrent: () => true,
});
const runScmCommand: typeof runCanonicalScmCommand = input => runWithScmCommandRunner(runner, () => runCanonicalScmCommand(input));
const probeScmExecutableAvailable: typeof probeCanonicalScmExecutableAvailable = input => runWithScmCommandRunner(runner, () => probeCanonicalScmExecutableAvailable(input));

    it('passes a real Git patch to patch-id without charging its bytes to captured output', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-patch-pipe-'));
        try {
            initRepo(cwd);
            writeFileSync(join(cwd, 'a.txt'), 'patch data\n'.repeat(2_000));
            const args = ['diff', '--no-color', '--no-ext-diff', 'HEAD'];
            const patch = execFileSync('git', args, { cwd, stdio: 'pipe' });
            const expected = execFileSync('git', ['patch-id', '--stable'], { cwd, input: patch, encoding: 'utf8' });
            const input = {
                bin: 'git', cwd, args, pipeTo: ['patch-id', '--stable'], maxOutputBytes: 128,
            };
            const result = await runScmCommand(input);
            expect(result).toMatchObject({ success: true, stdout: expected });
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

    it('fails the pipeline when Git patch-id refuses the producer output', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-patch-consumer-'));
        try {
            initRepo(cwd);
            writeFileSync(join(cwd, 'a.txt'), 'different text\n');
            const input = {
                bin: 'git', cwd, args: ['diff', '--no-color', '--no-ext-diff', 'HEAD'],
                pipeTo: ['patch-id', '--invalid-patch-id-option'],
            };
            const result = await runScmCommand(input);
            expect(result).toMatchObject({ success: false, exitCode: 129, stdout: '' });
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

    it('never returns a usable patch-id from a producer that emits a valid patch and then fails', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-patch-producer-'));
        try {
            initRepo(cwd);
            writeFileSync(join(cwd, 'a.txt'), 'different text\n');
            const patch = execFileSync('git', ['diff', 'HEAD'], { cwd });
            const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: patch, encoding: 'utf8' }).trim();
            const args = ['cat-file', '--batch-command'];
            const stdin = `contents ${blob}\ninvalid-command\n`;
            const failedProducer = spawnSync('git', args, { cwd, input: stdin });
            expect(failedProducer.status).toBe(128);
            expect(execFileSync('git', ['patch-id', '--stable'], {
                cwd, input: failedProducer.stdout, encoding: 'utf8',
            })).toMatch(/^[a-f0-9]+ /);
            const input = {
                bin: 'git', cwd, args, stdin, pipeTo: ['patch-id', '--stable'],
            };
            const result = await runScmCommand(input);
            expect(result).toMatchObject({ success: false, exitCode: 128, stdout: '' });
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

    it.each(['timeout', 'cancel'] as const)('settles when a placed Git consumer stalls (%s)', async reason => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-patch-stalled-consumer-'));
        const controller = new AbortController();
        const remote = createServer();
        try {
            initRepo(cwd);
            remote.listen(0, '127.0.0.1');
            await once(remote, 'listening');
            const address = remote.address();
            if (!address || typeof address === 'string') throw new Error('Expected Git test remote to listen on TCP');
            // Hold the real Git HTTP request open until the caller stops the operation.
            let socketClosed = false;
            remote.once('request', request => {
                request.socket.once('close', () => { socketClosed = true; });
                if (reason === 'cancel') controller.abort();
            });
            const input = {
                bin: 'git', cwd, args: ['diff', 'HEAD'],
                pipeTo: ['ls-remote', `http://127.0.0.1:${address.port}/repo.git`],
                signal: controller.signal,
                ...(reason === 'timeout' ? { timeoutMs: 2_500 } : {}),
            };
            const result = await runScmCommand(input);
            expect(result).toMatchObject({
                success: false, timedOut: reason === 'timeout', aborted: reason === 'cancel', stdout: '',
            });
            await expect.poll(() => socketClosed).toBe(true);
        } finally {
            controller.abort();
            remote.closeAllConnections();
            remote.close();
            rmSync(cwd, { recursive: true, force: true });
        }
    }, 15_000);

    it('reports status without writing the optional index refresh', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-optional-locks-'));
        try {
            initRepo(cwd);
            const index = join(cwd, '.git', 'index');
            const originalIndex = readFileSync(index);
            // Make Git recheck the content of a tracked file whose stat data changed.
            utimesSync(join(cwd, 'a.txt'), 946684800, 946684800);
            writeFileSync(join(cwd, 'new.txt'), 'new\n');

            const status = await runScmCommand({ bin: 'git', cwd, args: ['status', '--porcelain'],
                env: { GIT_OPTIONAL_LOCKS: '1' } });
            expect(status).toMatchObject({ success: true, stdout: '?? new.txt\n' });
            expect(readFileSync(index).equals(originalIndex)).toBe(true);

            const add = await runScmCommand({ bin: 'git', cwd, args: ['add', '--', 'new.txt'] });
            expect(add.success, add.stderr).toBe(true);
            expect(execFileSync('git', ['ls-files', '--', 'new.txt'], { cwd, encoding: 'utf8' })).toBe('new.txt\n');
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

    it('reads a working-tree diff without writing the index or naming a file that only looks changed', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-diff-index-'));
        try {
            initRepo(cwd);
            const index = join(cwd, '.git', 'index');
            const originalIndex = readFileSync(index);
            // Git rewrites the index when a tracked file has new times and the same content.
            utimesSync(join(cwd, 'a.txt'), 946684800, 946684800);

            for (const args of [['diff'], ['diff', '--numstat', '-z'], ['diff', 'HEAD', '--']]) {
                expect(await runScmCommand({ bin: 'git', cwd, args })).toMatchObject({ success: true, stdout: '' });
                expect(readFileSync(index).equals(originalIndex)).toBe(true);
            }
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });

describe('runScmCommand output limits', () => {
    it('reads a registered Git history page using the hosted Session budget', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-hosted-history-'));
        const registration = createGitScmBackendRuntimeRegistration();
        const backend = createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' },
            qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
            scmCommandRunner: runner,
        });
        const context = { cwd, projectKey: `test:${cwd}`, detection: { isRepo: true, rootPath: cwd, mode: '.git' as const } };
        const subject = 'history '.repeat(64).trim();
        try {
            initRepo(cwd);
            execFileSync('git', ['commit', '--allow-empty', '-m', subject], { cwd, stdio: 'pipe' });
            const gitExecPath = execFileSync('git', ['--exec-path'], { cwd, encoding: 'utf8' }).trim();
            const binPath = [gitExecPath, join(gitExecPath, '..', '..', 'bin')].join(delimiter);
            vi.stubEnv('HAPPIER_SCM_MAX_OUTPUT_BYTES', '256');
            const history = () => backend.logList({ context, request: { cwd, limit: 1 } });
            await expect(history()).resolves.toMatchObject({ success: false, error: expect.stringContaining('(256 bytes)') });
            await runAddedHostedSession({
                environment: { PATH: binPath, HAPPIER_SCM_MAX_OUTPUT_BYTES: '2048' },
                workingDirectory: cwd, end() {},
            }, async () => {
                const result = await history();
                expect(result, JSON.stringify(result)).toMatchObject({ success: true, entries: [{ subject }] });
            });
        } finally {
            vi.unstubAllEnvs();
            rmSync(cwd, { recursive: true, force: true });
        }
    });

    it('pushes with the invoking hosted Session global Git configuration', async () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-scm-session-push-'));
        const workspace = join(root, 'workspace');
        const destination = join(root, 'destination.git');
        try {
            execFileSync('git', ['init', '-q', workspace]);
            initRepo(workspace);
            execFileSync('git', ['init', '--bare', '-q', destination]);
            execFileSync('git', ['remote', 'add', 'origin', 'session-global:'], { cwd: workspace });
            const config = join(root, 'session.gitconfig');
            writeFileSync(config, `[url "${destination.replaceAll('\\', '/')}"]\n\tinsteadOf = session-global:\n`);
            const result = await runAddedHostedSession({ environment: { ...process.env, GIT_CONFIG_GLOBAL: config },
                workingDirectory: workspace, end() {} }, () => runScmCommand({ bin: 'git', cwd: workspace,
                args: ['push', 'origin', 'HEAD:refs/heads/session'] }));
            expect(result, JSON.stringify(result)).toMatchObject({ success: true });
            expect(execFileSync('git', ['rev-parse', 'refs/heads/session'], { cwd: destination, encoding: 'utf8' }))
                .toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('uses the hosted Session output budget and lets explicit command limits win', async () => {
        await runAddedHostedSession({
            environment: { ...process.env, HAPPIER_SCM_MAX_OUTPUT_BYTES: '8' },
            workingDirectory: tmpdir(), end() {},
        }, async () => {
            const limited = await runScmCommand({ bin: 'git', cwd: tmpdir(), args: ['--version'] });
            expect(limited).toMatchObject({ success: false, outputLimitExceeded: true });
            const explicit = await runScmCommand({ bin: 'git', cwd: tmpdir(), args: ['--version'], maxOutputBytes: 1024 });
            expect(explicit.success).toBe(true);
        });
    });

    it('inherits each hosted Session environment and home path while preserving command overrides', async () => {
        const homes = ['first', 'second'].map(name => mkdtempSync(join(tmpdir(), 'happier-scm-' + name + '-')));
        try {
            await Promise.all(homes.map((home, index) => runAddedHostedSession({
                environment: { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_COUNT: '1',
                    GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'session-' + index },
                workingDirectory: home, end() {},
            }, async () => {
                const cwd = resolveTildePath('~');
                const inherited = await runScmCommand({ bin: 'git', cwd, args: ['config', '--get', 'user.name'] });
                expect(inherited).toMatchObject({ success: true, stdout: 'session-' + index + '\n' });
                const overridden = await runScmCommand({ bin: 'git', cwd, args: ['config', '--get', 'user.name'],
                    env: { GIT_CONFIG_VALUE_0: 'command-override' } });
                expect(overridden).toMatchObject({ success: true, stdout: 'command-override\n' });
                expect(cwd).toBe(home);
            })));
        } finally { for (const home of homes) rmSync(home, { recursive: true, force: true }); }
    });

    it('keeps Git ownership checks on when the host config trusts every directory', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-safe-dir-'));
        try {
            execFileSync('git', ['init', '-q'], { cwd: workspace });
            const globalConfig = join(workspace, 'host-gitconfig');
            writeFileSync(globalConfig, '[safe]\n\tdirectory = *\n');
            const result = await runScmCommand({ bin: 'git', cwd: workspace, args: ['rev-parse', '--git-dir'],
                env: { GIT_CONFIG_GLOBAL: globalConfig, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', LC_ALL: 'C' } });
            expect(result.success).toBe(false);
            expect(result.stderr).toContain('dubious ownership');
        } finally { rmSync(workspace, { recursive: true, force: true }); }
    });

    it('preserves complete valid output beyond the former implicit 4 MiB ceiling', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-large-'));
        try {
            execFileSync('git', ['init', '-q'], { cwd: workspace });
            const content = `${'x'.repeat(4 * 1024 * 1024)}\nlast complete record\n`;
            const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
                cwd: workspace, input: content, encoding: 'utf8',
            }).trim();
            const result = await runScmCommand({ bin: 'git', cwd: workspace, args: ['cat-file', 'blob', blob] });
            expect(result.success).toBe(true);
            expect(result.stdout).toBe(content);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });

    it('fails through host executable resolution when the SCM tool is missing', async () => {
        const originalPath = process.env.PATH;
        process.env.PATH = '';
        try {
            const result = await runScmCommand({
                bin: 'git',
                cwd: tmpdir(),
                args: ['--version'],
                timeoutMs: 5000,
            });

            expect(result).toEqual(expect.objectContaining({
                success: false,
                exitCode: -1,
                executableMissing: true,
            }));
            expect(result.stderr).toContain('SCM executable not found');
            expect(result.stderr).toContain('dep.git');
        } finally {
            process.env.PATH = originalPath;
        }
    });

    it('fails deterministically when command output exceeds configured limit', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-limit-'));
        initRepo(workspace);

        const result = await runScmCommand({
            bin: 'git',
            cwd: workspace,
            args: ['rev-parse', 'HEAD'],
            timeoutMs: 5000,
            maxOutputBytes: 8,
        });

        expect(result.success).toBe(false);
        expect(result.outputLimitExceeded).toBe(true);
        expect(result.stderr.toLowerCase()).toContain('output limit');
    });

    it('succeeds when output remains within configured limit', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-ok-'));
        initRepo(workspace);

        const result = await runScmCommand({
            bin: 'git',
            cwd: workspace,
            args: ['rev-parse', '--is-inside-work-tree'],
            timeoutMs: 5000,
            maxOutputBytes: 1024,
        });

        expect(result.success).toBe(true);
        expect(result.outputLimitExceeded).not.toBe(true);
        expect(result.stdout.trim()).toBe('true');
    });

    it('preserves explicit removal of an inherited command environment value', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-runtime-env-'));
        const inherited = process.env.GIT_INDEX_FILE;
        try {
            initRepo(workspace);
            process.env.GIT_INDEX_FILE = join(workspace, 'wrong-index');
            const result = await runScmCommand({ bin: 'git', cwd: workspace,
                args: ['rev-parse', '--git-path', 'index'], env: { GIT_INDEX_FILE: undefined } });
            expect(result.success).toBe(true);
            expect(resolve(workspace, result.stdout.trim())).toBe(join(workspace, '.git', 'index'));
        } finally {
            if (inherited === undefined) delete process.env.GIT_INDEX_FILE;
            else process.env.GIT_INDEX_FILE = inherited;
            rmSync(workspace, { recursive: true, force: true });
        }
    });
});

describe('probeScmExecutableAvailable', () => {
    it('reports an SCM runtime dependency as unavailable when host resolution cannot find it', async () => {
        const originalPath = process.env.PATH;
        process.env.PATH = '';
        try {
            await expect(probeScmExecutableAvailable({ bin: 'git', timeoutMs: 5000 })).resolves.toBe(false);
        } finally {
            process.env.PATH = originalPath;
        }
    });

    it('reports an installed SCM runtime dependency as available without a repository', async () => {
        await expect(probeScmExecutableAvailable({ bin: 'git', timeoutMs: 5000 })).resolves.toBe(true);
    });
});

describe('runScmCommand stdin interaction', () => {
    it.each([
        ['main', 'commit'], ['linked', 'commit'], ['detached', 'commit'], ['main', 'abort'],
    ] as const)('holds Git HEAD/ref locks in %s until the prepared transaction receives %s', async (mode, decision) => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-transaction-'));
        try {
            initRepo(workspace);
            const cwd = mode === 'linked' ? join(workspace, 'linked') : workspace;
            if (mode === 'linked') execFileSync('git', ['worktree', 'add', '-b', 'linked', cwd], { cwd: workspace, stdio: 'pipe' });
            if (mode === 'detached') execFileSync('git', ['checkout', '--detach'], { cwd, stdio: 'pipe' });
            const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
            const parent = git(['rev-parse', 'HEAD']);
            const branch = mode === 'detached' ? null : git(['symbolic-ref', 'HEAD']);
            const headLock = `${resolve(cwd, git(['rev-parse', '--git-path', 'HEAD']))}.lock`;
            const branchLock = branch ? `${resolve(cwd, git(['rev-parse', '--git-path', branch]))}.lock` : null;
            const candidate = git(['commit-tree', 'HEAD^{tree}', '-p', parent, '-m', 'candidate']);
            let prepared = false;
            const result = await runScmCommand({
                bin: 'git', cwd, args: ['update-ref', '--stdin'],
                stdin: `start\nupdate HEAD ${candidate} ${parent}\nprepare\n`,
                stdinInteraction: {
                    readyLine: 'prepare: ok',
                    respond: async () => {
                        prepared = true;
                        if (branch) expect(git(['symbolic-ref', 'HEAD'])).toBe(branch);
                        else expect(() => git(['symbolic-ref', 'HEAD'])).toThrow();
                        expect(git(['rev-parse', 'HEAD'])).toBe(parent);
                        expect(existsSync(headLock)).toBe(true);
                        if (branchLock) expect(existsSync(branchLock)).toBe(true);
                        expect(() => git(['symbolic-ref', 'HEAD', 'refs/heads/other'])).toThrow();
                        expect(() => git(['update-ref', branch ?? 'HEAD', candidate, parent])).toThrow();
                        return `${decision}\n`;
                    },
                },
            });
            expect(prepared).toBe(true);
            expect(result.success).toBe(true);
            expect(result.stdout).toContain(`${decision}: ok`);
            expect(git(['rev-parse', 'HEAD'])).toBe(decision === 'commit' ? candidate : parent);
            expect(existsSync(headLock)).toBe(false);
            if (branchLock) expect(existsSync(branchLock)).toBe(false);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });

    it('releases a prepared Git transaction when the response callback rejects', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-transaction-error-'));
        try {
            initRepo(workspace);
            const parent = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim();
            const result = await runScmCommand({
                bin: 'git', cwd: workspace, args: ['update-ref', '--stdin'],
                stdin: `start\nupdate HEAD ${parent} ${parent}\nprepare\n`,
                stdinInteraction: { readyLine: 'prepare: ok', respond: () => { throw new Error('HEAD identity refused'); } },
            });
            expect(result.success).toBe(false);
            expect(result.stderr).toContain('HEAD identity refused');
            expect(existsSync(join(workspace, '.git', 'HEAD.lock'))).toBe(false);
            expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()).toBe(parent);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });

    it('never calls the response callback when Git rejects preparation', async () => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-transaction-refusal-'));
        try {
            initRepo(workspace);
            let called = false;
            const result = await runScmCommand({
                bin: 'git', cwd: workspace, args: ['update-ref', '--stdin'],
                stdin: 'start\nupdate HEAD 0000000000000000000000000000000000000000 0000000000000000000000000000000000000000\nprepare\n',
                stdinInteraction: { readyLine: 'prepare: ok', respond: () => { called = true; return 'commit\n'; } },
            });
            expect(result.success).toBe(false);
            expect(called).toBe(false);
            expect(existsSync(join(workspace, '.git', 'HEAD.lock'))).toBe(false);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });

    it.each(['timeout', 'cancel'] as const)('releases prepared native locks after %s while the response is pending', async (reason) => {
        const workspace = mkdtempSync(join(tmpdir(), 'happier-scm-transaction-interrupted-'));
        try {
            initRepo(workspace);
            const parent = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim();
            const controller = new AbortController();
            let prepared = false;
            const result = await runScmCommand({
                bin: 'git', cwd: workspace, args: ['update-ref', '--stdin'],
                stdin: `start\nupdate HEAD ${parent} ${parent}\nprepare\n`,
                timeoutMs: 1000,
                signal: controller.signal,
                stdinInteraction: {
                    readyLine: 'prepare: ok',
                    respond: () => {
                        prepared = true;
                        expect(existsSync(join(workspace, '.git', 'HEAD.lock'))).toBe(true);
                        if (reason === 'cancel') controller.abort();
                        return new Promise<string>(() => {});
                    },
                },
            });
            expect(prepared).toBe(true);
            expect(result.success).toBe(false);
            if (reason === 'timeout') expect(result.timedOut).toBe(true);
            expect(existsSync(join(workspace, '.git', 'HEAD.lock'))).toBe(false);
            expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()).toBe(parent);
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });
});
});

describe('workingDirectoryMissing error-code gating', () => {
    it.each(['agent_isolation_unavailable', 'workspace_exec_isolation_unavailable'] as const)(
        'does not set workingDirectoryMissing on %s even when cwd is missing',
        async code => {
            const missingCwd = join(tmpdir(), `happier-scm-missing-${code}-${Date.now()}`);
            const result = await runWithScmCommandRunner(async () => {
                throw Object.assign(new Error(code), { code });
            }, () => runCanonicalScmCommand({ bin: 'git', cwd: missingCwd, args: ['status'] }));
            expect(result.success).toBe(false);
            expect(result.stderr).toBe(code);
            expect(result.workingDirectoryMissing).toBeUndefined();
        },
    );

    it.each(['plugin_exec_cwd_unavailable', 'plugin_exec_spawn_failed'] as const)(
        'sets workingDirectoryMissing on %s when cwd is missing',
        async code => {
            const missingCwd = join(tmpdir(), `happier-scm-missing-${code}-${Date.now()}`);
            const result = await runWithScmCommandRunner(async () => {
                throw Object.assign(new Error(code), { code });
            }, () => runCanonicalScmCommand({ bin: 'git', cwd: missingCwd, args: ['status'] }));
            expect(result.success).toBe(false);
            expect(result.stderr).toBe(code);
            expect(result.workingDirectoryMissing).toBe(true);
        },
    );

    it('says inside a Machine route that the folder is gone, instead of refusing to run', async () => {
        const missingCwd = join(tmpdir(), `happier-scm-missing-route-${Date.now()}`);
        const result = await runWithScmCommandRunner(async () => {
            throw Object.assign(new Error('gone'), { code: 'plugin_exec_cwd_unavailable', execLaunch: 'notStarted' });
        }, () => runWithScmCommandOperation(undefined, () => runCanonicalScmCommand({ bin: 'git', cwd: missingCwd, args: ['status'] })));
        expect(result.workingDirectoryMissing).toBe(true);
    });

    it.each([
        { diagnosticCode: 'PLUGIN_EXEC_PROCESS_FAILED', expectedMissing: true },
        { diagnosticCode: 'PLUGIN_EXEC_ABORTED', expectedMissing: undefined },
    ] as const)('gates workingDirectoryMissing on Exec child failure diagnostic %s', async ({ diagnosticCode, expectedMissing }) => {
        const missingCwd = join(tmpdir(), `happier-scm-exec-missing-${diagnosticCode}-${Date.now()}`);
        const runner = createScmCommandRunnerFromExecService({
            systemTools: {
                async resolve() {
                    return { executable: { kind: 'systemTool', grantId: 'scm:git' } };
                },
            },
            async spawn() {
                return {
                    onOutput() { return { dispose() {} }; },
                    async write() {},
                    async closeStdin() {},
                    async wait() {
                        return { termination: { observed: { kind: 'failed', diagnostic: { code: diagnosticCode } } } };
                    },
                    async dispose() {},
                };
            },
        } as unknown as Parameters<typeof createScmCommandRunnerFromExecService>[0]);
        const result = await runner({ bin: 'git', cwd: missingCwd, args: ['status'] });
        expect(result.success).toBe(false);
        expect(result.workingDirectoryMissing).toBe(expectedMissing);
    });
});


describe.each(['global', 'local'] as const)('requester Git credential custody (%s config)', scope => {
    it.each(['URL-scoped header', 'URL rewrite', 'cookie file', 'authenticated proxy', 'partial checkout'] as const)(
        'keeps the Machine owner’s %s off a different requester’s fetch', async form => {
            const cwd = mkdtempSync(join(tmpdir(), 'happier-scm-requester-auth-'));
            const markers: boolean[] = [];
            const proxy = form === 'authenticated proxy';
            const remote = createServer((request, response) => {
                markers.push(Boolean(request.headers.authorization || request.headers.cookie || request.headers['proxy-authorization']));
                response.writeHead(proxy ? 407 : 401, proxy ? { 'Proxy-Authenticate': 'Basic realm="fixture"' }
                    : { 'WWW-Authenticate': 'Basic realm="fixture"' });
                response.end();
            });
            try {
                initRepo(cwd);
                remote.listen(0, '127.0.0.1');
                await once(remote, 'listening');
                const address = remote.address();
                if (!address || typeof address === 'string') throw new Error('Expected Git test remote to listen on TCP');
                const url = `http://127.0.0.1:${address.port}/app.git`;
                const globalConfig = join(cwd, 'fixture.gitconfig');
                const configure = (key: string, value: string) => execFileSync('git', ['config',
                    ...(scope === 'global' ? ['--file', globalConfig] : ['--local']), key, value], { cwd, stdio: 'pipe' });
                const partial = form === 'partial checkout';
                if (partial) {
                    for (const [key, value] of [['core.repositoryFormatVersion', '1'], ['extensions.partialClone', 'origin'],
                        ['remote.origin.url', url], ['remote.origin.promisor', 'true']]) {
                        execFileSync('git', ['config', '--local', key!, value!], { cwd, stdio: 'pipe' });
                    }
                }
                if (form === 'URL-scoped header' || partial) {
                    configure(`http.${url}.extraHeader`, 'Authorization: Basic fixture-owner');
                } else if (form === 'URL rewrite') {
                    const authenticated = new URL(url);
                    authenticated.username = 'fixture-owner';
                    authenticated.password = 'fixture-only';
                    configure(`url.${authenticated.href}.insteadOf`, url);
                } else if (form === 'cookie file') {
                    const cookieFile = join(cwd, 'fixture.cookies');
                    writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n127.0.0.1\tFALSE\t/\tFALSE\t0\tsession\tfixture-only\n');
                    configure('http.cookieFile', cookieFile);
                } else {
                    configure('http.proxy', `http://fixture-owner:fixture-only@127.0.0.1:${address.port}`);
                    configure('http.proxyAuthMethod', 'basic');
                }
                // A local read of an object the partial checkout lacks makes Git fetch it.
                const command = { bin: 'git', cwd, args: partial ? ['cat-file', '-e', 'f'.repeat(40)] : ['ls-remote', url], env: {
                    GIT_CONFIG_GLOBAL: scope === 'global' ? globalConfig : devNull, GIT_CONFIG_NOSYSTEM: '1',
                    GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: undefined, GIT_TERMINAL_PROMPT: '0',
                    HTTP_PROXY: undefined, HTTPS_PROXY: undefined, ALL_PROXY: undefined, NO_PROXY: '',
                    http_proxy: undefined, https_proxy: undefined, all_proxy: undefined, no_proxy: '',
                } };
                const owner = await runCanonicalScmCommand(command);
                expect(owner.success).toBe(false);
                expect(markers).toContain(true);

                const before = markers.length;
                const requester = await runWithAdmittedScmRequesterCredentials(null, () => runCanonicalScmCommand(command));
                expect(requester.success).toBe(false);
                expect(markers.slice(before)).not.toContain(true);
            } finally {
                remote.closeAllConnections();
                remote.close();
                rmSync(cwd, { force: true, recursive: true });
            }
        },
    );
});
