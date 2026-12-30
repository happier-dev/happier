import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';

import { bindHostedSessionId, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createPluginTerminalHostService } from '@/plugins/runtime/context/terminalHost';
import { createPluginTranscriptFileFollowService } from '@/plugins/runtime/context/transcripts/fileFollow';
import { getAgentTerminalSessionManager } from '@/terminal/pty/agentTerminals';
import { createPtyTerminalHostAdapter } from '@/terminal/pty/hostAdapter';

import {
    createEventsFixture,
    createPluginContextFixture,
    createTerminalHostFixture,
} from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import {
    createClaudeUnifiedTerminalTurnOperations,
    type ClaudeUnifiedPromptDeliveryOutcome,
} from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';

type TerminalExitListener = Parameters<
    NonNullable<ReturnType<typeof createPluginTerminalHostService>['subscribeExit']>
>[1];

async function withHeldTranscript(
    tail: string,
    run: (fixture: Readonly<{
        cwd: string;
        sessionId: string;
        transcript: string;
        fileFollow: ReturnType<typeof createPluginTranscriptFileFollowService>;
        replace: () => Promise<boolean>;
        subscribe: (listener: TerminalExitListener) => ReturnType<
            NonNullable<ReturnType<typeof createPluginTerminalHostService>['subscribeExit']>
        >;
    }>) => Promise<void>,
): Promise<void> {
    const cwd = await mkdtemp(join(tmpdir(), 'held-agent-exit-'));
    try {
        await runInHostedSessionScope({}, async () => {
            const sessionId = 'held-agent-replacement';
            const ready = join(cwd, 'ready');
            const transcript = join(cwd, 'transcript.jsonl');
            bindHostedSessionId(sessionId);
            await writeFile(transcript, '');
            const child = [
                'const fs = require("node:fs");',
                'process.on("SIGTERM", () => { fs.appendFileSync(' + JSON.stringify(transcript) + ', ' + JSON.stringify(tail) + '.replace("fixture-exit-timestamp", new Date().toISOString())); process.exit(0); });',
                'fs.writeFileSync(' + JSON.stringify(ready) + ', "ready");',
                'setInterval(() => {}, 1_000);',
            ].join('\n');
            const terminals = getAgentTerminalSessionManager();
            const adapter = createPtyTerminalHostAdapter({ terminals });
            const service = createPluginTerminalHostService({
                hasCapability: capability => capability === 'terminalHost',
                resolveTerminalHost: () => ({ status: 'resolved', adapter, reason: 'pty' }),
                resolveAgentCliLaunch: () => ({ command: process.execPath, args: ['-e', child], providerExitOwnership: 'direct' }),
                disposeHost: ({ handle }) => adapter.dispose(handle),
            });
            const handle = await service.createOrAttachHost({
                preference: 'pty',
                sessionName: sessionId,
                workingDirectory: cwd,
                launch: { kind: 'agent-cli', agentId: 'claude' },
            });
            try {
                await vi.waitFor(() => access(ready));
                expect((await service.evaluateLiveness(handle)).paneAlive).toBe(true);
                await run({
                    cwd,
                    sessionId,
                    transcript,
                    fileFollow: createPluginTranscriptFileFollowService({
                        allowedPaths: [transcript],
                        watchFile: () => () => {},
                    }),
                    replace: () => terminals.exitHeldAgentForReplacement(sessionId),
                    subscribe: listener => service.subscribeExit!(handle, listener),
                });
            } finally {
                await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
                await terminals.dispose();
            }
        });
    } finally {
        await rm(cwd, { force: true, recursive: true });
    }
}

it.skipIf(process.platform === 'win32').each([true, false])(
    'awaits the held replacement exit and drains the transcript (complete: %s)',
    async complete => {
        const tailRows = [
            { type: 'queue-operation', operation: 'enqueue', content: 'waiting' },
            { type: 'user', message: { content: 'waiting' } },
        ];
        const tail = tailRows.map(row => JSON.stringify(row) + '\n').join('') + (complete ? '' : '{');
        await withHeldTranscript(tail, async ({ transcript, fileFollow, replace, subscribe }) => {
            const events: boolean[] = [];
            const rows: unknown[] = [];
            const errors: string[] = [];
            const follower = await fileFollow.follow({
                path: transcript,
                startAt: 'beginning',
                policy: { maxDrainRowsPerTick: 1 },
                onLine: ({ line }) => { rows.push(JSON.parse(line)); },
                onError: error => { errors.push(String(error)); },
            });
            let drain: boolean | undefined;
            const subscription = await subscribe(async exit => {
                await setImmediate();
                events.push(exit.nativeExited === true && exit.plannedReplacement === true);
                await follower.close({ finalDrain: true, onEndedDrain: ended => { drain = ended; } });
            });
            try {
                expect(await replace()).toBe(true);
                expect(await readFile(transcript, 'utf8')).toBe(tail);
                expect.soft(events).toEqual([true]);
                expect.soft(drain).toBe(complete);
                expect.soft(rows).toEqual(tailRows);
                expect(errors).toEqual([]);
            } finally {
                await subscription?.dispose();
                await follower.close();
            }
        });
    },
    20_000,
);

it.skipIf(process.platform === 'win32')('continues a held replacement with uncertain delivery when row publication stalls', async () => {
    const nativeSessionId = 'native-session';
    const steer = 'the queued steer';
    const enqueue = {
        type: 'queue-operation',
        operation: 'enqueue',
        content: steer,
        sessionId: nativeSessionId,
        timestamp: 'fixture-exit-timestamp',
    };
    await withHeldTranscript(JSON.stringify(enqueue) + '\n', async ({ cwd, sessionId, transcript, fileFollow, replace, subscribe }) => {
        const terminal = createTerminalHostFixture().service;
        terminal.subscribeExit = (_handle, listener) => subscribe(listener);
        const fixture = createPluginContextFixture(terminal, createEventsFixture().service);
        let rowStarted = false;
        const releaseRow = Promise.withResolvers<void>();
        const ctx = {
            ...fixture,
            agentRuntime: {
                ...fixture.agentRuntime,
                transcripts: {
                    ...fixture.agentRuntime.transcripts,
                    fileFollow: {
                        follow: (input: Parameters<typeof fileFollow.follow>[0]) => fileFollow.follow({
                            ...input,
                            onLine: async row => {
                                await input.onLine(row);
                                rowStarted = true;
                                await releaseRow.promise;
                            },
                        }),
                    },
                },
            },
        };
        const operations = createClaudeUnifiedTerminalTurnOperations({
            ctx, directory: cwd, happierSessionId: sessionId,
            hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
        });
        const outcomes: ClaudeUnifiedPromptDeliveryOutcome[] = [];
        const returned = vi.fn();
        operations.setOnPromptDeliveryOutcome(outcome => outcomes.push(outcome));
        operations.setOnUndeliverablePrompts(returned);
        let steerDelivery: Promise<void> | undefined;
        let replacement: Promise<void> | undefined;
        try {
            await operations.sendProviderTurnPrompt('primary prompt');
            const hooks = vi.mocked(ctx.agentRuntime.sessionHooks.startServer).mock.calls[0]![0];
            await hooks.onSessionHook!(nativeSessionId, {
                hook_event_name: 'SessionStart', session_id: nativeSessionId, transcript_path: transcript, source: 'startup',
            });
            await hooks.onSessionHook!(nativeSessionId, {
                hook_event_name: 'UserPromptSubmit', session_id: nativeSessionId, prompt: 'primary prompt', prompt_id: 'primary',
            });
            vi.mocked(terminal.captureInputState).mockResolvedValue({
                stable: true,
                currentInput: '✻ Pondering… (esc to interrupt)\n│ > │',
                observedAt: Date.now(),
            });
            steerDelivery = operations.steerPrompt(steer, { localId: 'steer', userMessageSeq: 2 });
            void steerDelivery.catch(() => undefined);
            await vi.waitFor(() => {
                expect(vi.mocked(terminal.injectUserPrompt).mock.calls.map(([, input]) => input.text)).toEqual(['primary prompt', steer]);
            });

            let replacementFinished: boolean | undefined;
            replacement = replace().then(exited => { replacementFinished = exited; });
            await vi.waitFor(() => expect(rowStarted).toBe(true));
            await vi.waitFor(() => expect(replacementFinished).toBe(true), { timeout: 3_000 });
            expect(outcomes.filter(outcome => outcome.localIds?.includes('steer')))
                .toEqual([expect.objectContaining({ type: 'possible_write', localIds: ['steer'] })]);
            await steerDelivery;
            expect(returned).not.toHaveBeenCalled();
            expect(vi.mocked(terminal.injectUserPrompt).mock.calls.map(([, input]) => input.text)).toEqual(['primary prompt', steer]);
        } finally {
            releaseRow.resolve();
            await replacement;
            await operations.disposeProviderSession();
        }
    });
}, 20_000);
