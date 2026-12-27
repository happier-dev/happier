import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, onTestFinished } from 'vitest';

import {
    discoverDaemonSessionClientDurableMutationJournalSessionIds,
    resolveSessionClientDurableMutationJournalPaths,
} from './sessionClientDurableMutationPersistence';

const fixturePath = join(
    dirname(fileURLToPath(import.meta.url)),
    'sessionClientDurableMutationCustody.child.ts',
);
const cliRootDir = join(dirname(fixturePath), '../../../../../..');
const sourceRuntimePath = join(cliRootDir, '../../packages/cli-common/registerSourceRuntime.mjs');

type RunningChild = Readonly<{
    child: ChildProcess;
    completion: Promise<void>;
}>;

function startChild(params: Readonly<{
    mode: string;
    args: readonly string[];
    homeDir: string;
}>): RunningChild {
    const child = spawn(process.execPath, [
        '--conditions=happier-source', '--import', sourceRuntimePath,
        fixturePath, params.mode, ...params.args,
    ], {
        cwd: cliRootDir,
        env: {
            ...process.env,
            HAPPIER_HOME_DIR: params.homeDir,
            HAPPIER_ACTIVE_SERVER_ID: 'custody-process',
            HAPPIER_SERVER_URL: 'http://127.0.0.1:9',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
    const completion = new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(new Error(
                `Custody fixture ${params.mode} exited with code ${String(code)} signal ${String(signal)}\n${stdout}\n${stderr}`,
            ));
        });
    });
    return { child, completion };
}

async function waitForFile(filePath: string): Promise<void> {
    const deadline = Date.now() + 45_000;
    for (;;) {
        try {
            await access(filePath);
            return;
        } catch {
            if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${filePath}`);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    }
}

async function readJson<T>(filePath: string): Promise<T> {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

describe('session client durable mutation custody across processes', () => {
    it.each(['installed', 'guest', 'guest-shared'] as const)('replays an acknowledged exact wait cancel for the %s Account after the daemon dies before Home commits', async (account) => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-wait-cancel-restart-'));
        const sessionId = 'c123456789012345678901239';
        const homeWrite = join(homeDir, 'home-write');
        const replyPath = join(homeDir, 'cancel-reply.json');
        const committedPath = join(homeDir, 'committed-wait.json');
        const stage = startChild({ mode: 'wait-cancel-stage', args: [sessionId, homeWrite, replyPath, account], homeDir });
        const stageExit = stage.completion.catch((error: unknown) => error);
        let restarted: RunningChild | undefined;
        onTestFinished(async () => {
            for (const process of [stage, restarted]) {
                if (!process) continue;
                if (process.child.exitCode === null && process.child.signalCode === null) process.child.kill('SIGKILL');
                await process.completion.catch(() => {});
            }
            await rm(homeDir, { recursive: true, force: true });
        });

        await Promise.race([waitForFile(replyPath), stage.completion]);
        const reply = await readJson<{ result: unknown; expected: { issueFingerprint: string; armedAtMs: number } }>(replyPath);
        expect(reply.result).toMatchObject({ ok: true, status: 'cancelled' });
        await Promise.race([waitForFile(homeWrite), stage.completion]);
        await expect(access(committedPath)).rejects.toMatchObject({ code: 'ENOENT' });
        stage.child.kill('SIGKILL');
        await stageExit;
        expect(stage.child.signalCode).toBe('SIGKILL');

        restarted = startChild({ mode: 'wait-cancel-restart', args: [sessionId, homeWrite, committedPath, account], homeDir });
        await restarted.completion;
        expect(await readJson(committedPath)).toMatchObject({ ...reply.expected, status: 'cancelled' });
    }, 120_000);

    it('sends a stopped Run’s answer again under the same identity after the process dies before Home acknowledged it', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-stopped-answer-'));
        const sessionId = 'c123456789012345678901240';
        const sentPath = join(homeDir, 'sent.json');
        const returnedPath = join(homeDir, 'returned.json');
        const recoveredPath = join(homeDir, 'recovered.json');
        const stage = startChild({ mode: 'stopped-answer-stage', args: [sessionId, sentPath, returnedPath], homeDir });
        const stageExit = stage.completion.catch((error: unknown) => error);
        onTestFinished(async () => {
            if (stage.child.exitCode === null && stage.child.signalCode === null) stage.child.kill('SIGKILL');
            await stageExit;
            await rm(homeDir, { recursive: true, force: true });
        });

        await Promise.race([waitForFile(returnedPath), stage.completion]);
        expect(await readJson(returnedPath)).toMatchObject({ persisted: true, delivered: false, localId: 'stopped-answer' });
        expect(await readJson(sentPath)).toMatchObject({ localId: 'stopped-answer' });
        stage.child.kill('SIGKILL');
        await stageExit;
        expect(stage.child.signalCode).toBe('SIGKILL');

        // Home stores one row per local id, so the repeated send is the same answer. A second restart has nothing left.
        await startChild({ mode: 'runtime-recovery', args: [sessionId, recoveredPath], homeDir }).completion;
        expect(await readJson(recoveredPath)).toMatchObject({ deliveredTranscriptLocalIds: ['stopped-answer'] });
        await startChild({ mode: 'runtime-recovery', args: [sessionId, recoveredPath], homeDir }).completion;
        expect(await readJson(recoveredPath)).toMatchObject({ deliveredTranscriptLocalIds: [] });
    }, 120_000);

    it('characterizes legacy stale-snapshot loss then preserves disjoint journals through restart and ACK', async () => {
        const homeDir = await mkdtemp(join(tmpdir(), 'happier-custody-process-'));
        const controlDir = await mkdtemp(join(tmpdir(), 'happier-custody-control-'));
        const activeServerDir = join(homeDir, 'servers', 'custody-process');
        const sessionId = 'process/session?*';
        const legacyReadyRuntime = join(controlDir, 'legacy-runtime.ready');
        const legacyReadyDaemon = join(controlDir, 'legacy-daemon.ready');
        const legacyReleaseRuntime = join(controlDir, 'legacy-runtime.release');
        const legacyReleaseDaemon = join(controlDir, 'legacy-daemon.release');
        const runtimeReady = join(controlDir, 'runtime.ready');
        const runtimeRelease = join(controlDir, 'runtime.release');
        const runtimeResult = join(controlDir, 'runtime-result.json');
        const daemonResult = join(controlDir, 'daemon-result.json');

        try {
            const legacyRuntime = startChild({
                mode: 'legacy-stale-writer',
                args: [sessionId, 'runtime', legacyReadyRuntime, legacyReleaseRuntime],
                homeDir,
            });
            const legacyDaemon = startChild({
                mode: 'legacy-stale-writer',
                args: [sessionId, 'daemon', legacyReadyDaemon, legacyReleaseDaemon],
                homeDir,
            });
            await Promise.all([waitForFile(legacyReadyRuntime), waitForFile(legacyReadyDaemon)]);
            await writeFile(legacyReleaseRuntime, 'release');
            await legacyRuntime.completion;
            await writeFile(legacyReleaseDaemon, 'release');
            await legacyDaemon.completion;

            const legacyPaths = resolveSessionClientDurableMutationJournalPaths({
                activeServerDir,
                custody: 'runtime',
                sessionId,
            });
            const legacyFinal = await readJson<{ mutations: Array<{ mutationId: string }> }>(legacyPaths.queuePath);
            expect(legacyFinal.mutations.map((mutation) => mutation.mutationId)).toEqual(['legacy-daemon-exact']);
            await rm(legacyPaths.queuePath);

            const runtimeStage = startChild({
                mode: 'runtime-stage',
                args: [sessionId, runtimeReady, runtimeRelease],
                homeDir,
            });
            await waitForFile(runtimeReady);
            await startChild({ mode: 'daemon-stage', args: [sessionId], homeDir }).completion;
            await writeFile(runtimeRelease, 'release');
            await runtimeStage.completion;

            const runtimePaths = resolveSessionClientDurableMutationJournalPaths({
                activeServerDir,
                custody: 'runtime',
                sessionId,
            });
            const daemonPaths = resolveSessionClientDurableMutationJournalPaths({
                activeServerDir,
                custody: 'daemon',
                sessionId,
            });
            const runtimeBeforeRestart = await readJson<{
                mutations: Array<{ kind: string; mutationId: string; payload: { fieldId?: string } }>;
            }>(runtimePaths.queuePath);
            const daemonBeforeRestart = await readJson<{
                mutations: Array<{ kind: string; mutationId: string; payload: { fieldId?: string } }>;
            }>(daemonPaths.queuePath);
            expect(runtimeBeforeRestart.mutations.map((mutation) => [mutation.kind, mutation.payload.fieldId ?? mutation.mutationId])).toEqual([
                ['transcript_message_append', 'transcript:process/session?*:runtime-local'],
                ['registered_session_state_field', 'runtime.activity'],
            ]);
            expect(daemonBeforeRestart.mutations.map((mutation) => [mutation.kind, mutation.payload.fieldId ?? mutation.mutationId])).toEqual([
                ['session_turn_mutation', 'daemon-exact-queued'],
                ['registered_session_state_field', 'runtime.usageLimitRecovery'],
            ]);
            const daemonDeadLettersBeforeRestart = await readJson<{
                entries: Array<{ mutationId?: string; recoveryAttemptedAt?: number }>;
            }>(daemonPaths.deadLetterPath);
            expect(daemonDeadLettersBeforeRestart.entries).toEqual([
                expect.objectContaining({ mutationId: 'daemon-exact-dead-letter' }),
            ]);
            expect(await discoverDaemonSessionClientDurableMutationJournalSessionIds(activeServerDir)).toEqual([sessionId]);

            await Promise.all([
                startChild({ mode: 'runtime-recovery', args: [sessionId, runtimeResult], homeDir }).completion,
                startChild({ mode: 'daemon-recovery', args: [sessionId, daemonResult], homeDir }).completion,
            ]);

            const runtimeRecovered = await readJson<{
                deliveredTranscriptLocalIds: string[];
                deliveredFieldIds: string[];
            }>(runtimeResult);
            const daemonRecovered = await readJson<{
                deliveredExactMutationIds: string[];
                deliveredUsageMutationIds: string[];
            }>(daemonResult);
            expect(runtimeRecovered).toEqual({
                deliveredTranscriptLocalIds: ['runtime-local'],
                deliveredFieldIds: ['runtime.activity'],
            });
            expect(daemonRecovered.deliveredExactMutationIds.sort()).toEqual([
                'daemon-exact-dead-letter',
                'daemon-exact-queued',
            ]);
            expect(daemonRecovered.deliveredUsageMutationIds).toHaveLength(1);
            const daemonDeadLettersAfterRestart = await readJson<{
                entries: Array<{ mutationId?: string; recoveryAttemptedAt?: number }>;
            }>(daemonPaths.deadLetterPath);
            expect(daemonDeadLettersAfterRestart.entries).toEqual([
                expect.objectContaining({
                    mutationId: 'daemon-exact-dead-letter',
                    recoveryAttemptedAt: expect.any(Number),
                }),
            ]);
            await expect(access(runtimePaths.queuePath)).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(access(daemonPaths.queuePath)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await rm(controlDir, { recursive: true, force: true });
            await rm(homeDir, { recursive: true, force: true });
        }
    }, 180_000);
});
