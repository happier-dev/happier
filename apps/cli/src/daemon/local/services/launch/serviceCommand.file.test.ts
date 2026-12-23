import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { withTempDir } from '@/testkit/fs/tempDir';
import * as commands from './serviceCommand';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';
import { createFileTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';

describe('admitted service command finite file input', () => {
    it.each(['complete', 'earlyExit', 'cancel', 'readFailure'] as const)('settles the native reader and file custody: %s', async mode => {
        await withTempDir('happier-service-file-', async root => {
            // Larger than an OS pipe buffer, with bytes that cannot survive a text conversion.
            const bytes = Buffer.alloc(2 * 1024 * 1024);
            for (let index = 0; index < bytes.length; index++) bytes[index] = index % 256;
            const filePath = join(root, 'admitted-upload');
            await writeFile(filePath, bytes);
            const controller = new AbortController();
            const redaction = createProviderRedactionLease({ values: [] });
            const keys = [{ kind: 'composeProject' as const, dockerEndpoint: 'finite-file-fixture', projectName: root }];
            let released = false;
            let ready!: () => void;
            const started = new Promise<void>(resolve => { ready = resolve; });
            const watcher = watch(root, (_event, name) => { if (String(name) === 'ready') ready(); });
            const script = mode === 'complete'
                ? 'const h=require("node:crypto").createHash("sha256");process.stdin.on("data",c=>h.update(c));process.stdin.on("end",()=>process.stdout.write(h.digest("hex")));'
                : mode === 'earlyExit'
                    ? 'process.stdin.once("data",()=>{process.stderr.write("invalid archive",()=>process.exit(1));});process.stdin.resume();'
                    : mode === 'cancel'
                        ? `require("node:fs").writeFileSync(${JSON.stringify(join(root, 'ready'))}, "ready");setInterval(()=>{},1000);`
                        : `process.stdin.resume();process.stdin.on("end",()=>require("node:fs").writeFileSync(${JSON.stringify(join(root, 'eof'))},"eof"));`;
            try {
                await machineNativeEffectAdmission.run({ operation: { operationId: root, kind: 'restore', signal: controller.signal }, keys }, async context => {
                    const command = commands.admitNativeServiceCommandForHost({ context, async assertCurrent() {},
                        async observeNativeSettlement() { return true; }, async launch() {
                            return { command: process.execPath, args: ['-e', script], env: {}, secretRedactionLease: redaction,
                                release() { released = true; } };
                        } });
                    const pending = commands.executeAdmittedServiceCommand(commands.admitServiceCommandInputForHost({ command,
                        source: mode === 'readFailure' ? { kind: 'native', sizeBytes: bytes.length,
                            manifestHash: 'sha256:retained-upload', async readChunk({ offset, length }) {
                                // A native filesystem transport can fail after lending its first chunk.
                                if (offset > 0) throw new Error('Requester filesystem transport closed');
                                return bytes.subarray(offset, offset + length);
                            } } : createFileTransferPayloadSource({ filePath, sizeBytes: bytes.length }) }));
                    if (mode === 'cancel') { await started; controller.abort(); }
                    const result = await pending;
                    if (mode === 'complete') expect(result).toMatchObject({ kind: 'completed', exitCode: 0,
                        stdout: createHash('sha256').update(bytes).digest('hex') });
                    else if (mode === 'earlyExit') expect(result).toMatchObject({ kind: 'completed', exitCode: 1, stderr: 'invalid archive' });
                    else expect(result).toEqual({ kind: 'outcome_unknown' });
                    if (mode === 'complete' || mode === 'earlyExit') expect(released).toBe(true);
                    if (mode === 'readFailure') await expect(access(join(root, 'eof'))).rejects.toThrow();
                });
            } finally {
                watcher.close();
                await machineNativeEffectAdmission.reconcileUnknown({ keys, async observeSettled() { return true; } });
                redaction.close();
            }
            expect(released).toBe(true);
        });
    });

    it('closes stdin immediately for finite commands without stdin input so commands settle and release native effect admission', async () => {
        const redaction = createProviderRedactionLease({ values: [] });
        const keys = [{ kind: 'composeProject' as const, dockerEndpoint: 'finite-eof-fixture', projectName: 'eof-project' }];
        let released = false;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3000);
        try {
            await machineNativeEffectAdmission.run({ operation: { operationId: 'eof-command', kind: 'serviceCommand', signal: controller.signal }, keys }, async context => {
                const command = commands.admitNativeServiceCommandForHost({
                    context,
                    signal: controller.signal,
                    async assertCurrent() {},
                    async observeNativeSettlement() { return true; },
                    async launch() {
                        return {
                            command: process.execPath,
                            args: ['-e', 'process.stdin.resume();process.stdin.on("end",()=>process.stdout.write("eof-settled"));'],
                            env: {},
                            secretRedactionLease: redaction,
                            release() { released = true; },
                        };
                    },
                });
                const result = await commands.executeAdmittedServiceCommand(command);
                expect(result).toMatchObject({ kind: 'completed', exitCode: 0, stdout: 'eof-settled', stderr: '' });
            });
            expect(released).toBe(true);
            // Subsequent control/effect on the same composeProject must not be blocked by effect_in_progress.
            await expect(machineNativeEffectAdmission.run(
                { operation: { operationId: 'next-control', kind: 'serviceControl' }, keys },
                async () => 'control-admitted',
            )).resolves.toBe('control-admitted');
        } finally {
            clearTimeout(timeout);
            await machineNativeEffectAdmission.reconcileUnknown({ keys, async observeSettled() { return true; } });
            redaction.close();
        }
    });

    it('preserves observed command and shell results when release fails after settlement while retaining unsettled custody', async () => {
        const redaction = createProviderRedactionLease({ values: [] });
        const keys = [{ kind: 'composeProject' as const, dockerEndpoint: 'release-failure-fixture', projectName: 'proj-release' }];
        let commandReleaseAttempts = 0;
        let shellReleaseAttempts = 0;
        try {
            const cmdResult = await machineNativeEffectAdmission.run(
                { operation: { operationId: 'cmd-release-fail', kind: 'serviceExec' }, keys },
                async context => {
                    const command = commands.admitNativeServiceCommandForHost({
                        context,
                        async assertCurrent() {},
                        async launch() {
                            return {
                                command: process.execPath,
                                args: ['-e', 'process.stdout.write("proved-exit")'],
                                env: {},
                                secretRedactionLease: redaction,
                                release() {
                                    commandReleaseAttempts++;
                                    if (commandReleaseAttempts === 1) throw new Error('release boundary refused');
                                },
                            };
                        },
                    });
                    return await commands.executeAdmittedServiceCommand(command);
                },
            );
            expect(cmdResult).toMatchObject({ kind: 'completed', exitCode: 0, stdout: 'proved-exit' });
            await expect(machineNativeEffectAdmission.run(
                { operation: { operationId: 'cmd-contender', kind: 'serviceExec' }, keys },
                async () => 'should-block',
            )).rejects.toMatchObject({ code: 'effect_in_progress', actionOperationId: 'cmd-release-fail' });
            await machineNativeEffectAdmission.reconcileUnknown({ keys, async observeSettled() { return true; } });
            expect(commandReleaseAttempts).toBe(2);

            const shellResult = await machineNativeEffectAdmission.run(
                { operation: { operationId: 'shell-release-fail', kind: 'serviceShell' }, keys },
                async context => await commands.withAdmittedServiceShellForHost(
                    {
                        context,
                        async assertCurrent() {},
                        async launch() {
                            return {
                                command: process.execPath,
                                args: ['-e', ''],
                                env: {},
                                secretRedactionLease: redaction,
                                release() {
                                    shellReleaseAttempts++;
                                    if (shellReleaseAttempts === 1) throw new Error('shell release refused');
                                },
                            };
                        },
                    },
                    async () => ({ kind: 'client_exit', terminal: 'term-1', clientExit: { kind: 'exited', exit: { exitCode: 0, signal: null } } }),
                ),
            );
            expect(shellResult).toMatchObject({ kind: 'client_exit', terminal: 'term-1', clientExit: { kind: 'exited', exit: { exitCode: 0, signal: null } } });
            await expect(machineNativeEffectAdmission.run(
                { operation: { operationId: 'shell-contender', kind: 'serviceShell' }, keys },
                async () => 'should-block',
            )).rejects.toMatchObject({ code: 'effect_in_progress', actionOperationId: 'shell-release-fail' });
            await machineNativeEffectAdmission.reconcileUnknown({ keys, async observeSettled() { return true; } });
            expect(shellReleaseAttempts).toBe(2);
        } finally {
            await machineNativeEffectAdmission.reconcileUnknown({ keys, async observeSettled() { return true; } });
            redaction.close();
        }
    });
});
