import { expect, it } from 'vitest';

import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'session-execution-run-input-replay' });

it('rejoins a delivered encrypted Run input and returns its original answer on an exact CLI retry', async () => {
    const testDir = run.testDir('encrypted-attached-run');
    const home = await startProjectDaemonFixture({
        testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    });
    try {
        const owner = await home.createAccount('run-input-owner');
        const native = await createIsolatedFakeClaudeControlShim({
            testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
        });
        const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
        const { sessionId } = await home.assertKnownGoodSessionControl(owner, machine);
        const cli = (label: string, args: string[]) => runCliJson({
            testDir, label, args,
            cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.server.baseUrl,
            env: machine.cliEnv,
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            acceptedExitCodes: [1],
        });
        const started = await cli('start Run', [
            'session', 'run', 'start', sessionId, '--intent', 'agent', '--agent', 'claude',
            '--permission-mode', 'read-only', '--retention', 'resumable', '--run-class', 'long_lived',
            '--io-mode', 'request_response', '--instructions', 'Give an opening answer.', '--json',
        ]);
        expect(started).toMatchObject({ ok: true });
        const { runId } = ExecutionRunStartResponseSchema.parse(started.data);
        const marker = 'Attached Run instruction to deliver once';
        const send = (label: string, message: string) => cli(label, [
            'session', 'send', sessionId, message, '--run', runId, '--local-id', 'stable-run-input',
            '--wait', '--timeout', '90', '--json',
        ]);
        const first = await send('first send', marker);
        expect(first).toMatchObject({ ok: true });
        expect(first.data).toMatchObject({
            status: 'replied',
            inputMessageRef: { messageId: expect.any(String) },
            outcome: { kind: 'answer', messageRef: { messageId: expect.any(String) }, text: expect.stringMatching(/^FAKE_CLAUDE_ECHO_[\da-f]{16}$/u) },
        });

        const replay = await send('exact retry', marker);
        expect(replay, JSON.stringify(replay.error)).toMatchObject({ ok: true });
        expect(replay.data).toEqual(first.data);

        const changed = await send('different message with the same id', 'Changed Run instruction');
        expect(changed).toMatchObject({ ok: false, error: { code: 'session_input_idempotency_conflict' } });
        const inputs = (await readFakeClaudeLogEvents(native.logPath))
            .filter(event => event.type === 'sdk_stdin' && event.hasUserText === true)
            .map(event => typeof event.userText === 'string' ? event.userText : '');
        expect(inputs.filter(input => input.includes(marker))).toHaveLength(1);
        expect(inputs.some(input => input.includes('Changed Run instruction'))).toBe(false);
    } finally {
        await home.stop();
    }
});
