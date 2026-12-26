import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { describe, expect, it, vi } from 'vitest';

import { withKiloEngine } from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { canSteer, createRunParentSession, openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import claudeBackground from './recordings/claude-background.conversation.json';
import codexApproval from './recordings/codex-approval.conversation.json';
import type { SimulatedEngine, SimulatedVendor, WithSimulatedEngine } from './types';

const first = 'Start the work.';
const second = 'Check the first result.';
const third = 'Check the second result.';
const partial = 'This part was already written.';
const claudeReport = claudeBackground.steps[1]!.frames.flatMap(frame =>
    frame.type === 'assistant' ? frame.message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []);
const report = claudeReport[0]!;
const messageChoices = ['wait for turn', 'add to turn', 'stop and send'] as const;
const choices = ['Stop', ...messageChoices] as const;
type Choice = (typeof choices)[number];
const surfaces = ['Session', 'background Run', 'Run in a Session'] as const;
type Surface = (typeof surfaces)[number];
type Turn = Readonly<{ state: string; result?: unknown }>;
type Conversation = Readonly<{
    send(text: string, choice?: Exclude<Choice, 'Stop'>): Promise<void>;
    stop(): Promise<void>;
    readWorking(): boolean;
    readOpenAsks(): number;
    approve(): Promise<void>;
    readTurn(): Turn | undefined;
    readTexts?(): readonly string[];
    readStream?(): string;
}>;

async function withConversation(surface: Surface, engine: SimulatedEngine, run: (conversation: Conversation) => Promise<void>, bounded = false) {
    let streamed = '';
    const conversation = surface === 'Session'
        ? await openSession(engine, first)
        : await startRun(engine, first, {
            ...(bounded ? { bounded: true } : {}),
            ...(surface === 'Run in a Session' ? { attached: createRunParentSession(engine) } : {}),
            observeMessage(message) {
                if (message.type === 'model-output') streamed += message.textDelta ?? '';
            },
        });
    try {
        await run({
            send: (text, choice) => choice ? conversation.sendWhileBusy(text, choice) : conversation.send(text),
            stop: conversation.stop,
            readWorking: () => conversation.working,
            readOpenAsks: () => conversation.openAsks,
            approve: () => conversation.answer('approved'),
            readTurn() {
                if ('readRun' in conversation) return conversation.readRun()?.inputTurns?.last;
                const outcome = conversation.readOutcomes().at(-1);
                return outcome && { state: outcome.status };
            },
            ...(surface !== 'background Run' ? {
                readTexts() {
                    const { rows, agentState } = 'readTranscriptSources' in conversation
                        ? conversation.readTranscriptSources() : conversation.readRunTranscriptSources();
                    const state = createReducer();
                    reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
                    return [...state.messages.values()]
                        .flatMap(row => row.text === null ? [] : [row.text]);
                },
            } : {}),
            ...(surface !== 'Session' ? { readStream: () => streamed } : {}),
        });
    } finally {
        await conversation.dispose();
    }
}

const waiting = { timeout: 5000 };
const prompts = (vendor: SimulatedVendor, ...inputs: string[]) =>
    vi.waitFor(() => expect(vendor.prompts.map(row => row.text)).toEqual(inputs.map(text => expect.stringContaining(text))), waiting);

async function finishAnswer(vendor: SimulatedVendor, conversation: Conversation, answer: string) {
    await vendor.say(answer);
    await vendor.finishTurn();
    await vi.waitFor(() => {
        expect(conversation.readWorking()).toBe(false);
        expect(conversation.readTurn()?.state).toBe('completed');
        if (conversation.readTexts) expect(conversation.readTexts().filter(text => text.includes(answer))).toEqual([answer]);
        else expect(conversation.readTurn()?.result).toEqual({ kind: 'text', value: answer });
    }, waiting);
}

async function beginReport(vendor: SimulatedVendor, agent: string) {
    if (agent === 'Claude') {
        const { frames } = claudeBackground.steps[1]!;
        await vendor.replay!(frames.filter(frame => frame.type === 'system' && frame.subtype === 'task_notification'));
        await vendor.say(report);
        return () => vendor.replay!(frames.filter(frame => frame.type === 'result'));
    }
    // The autonomous Codex notification order captured by the evening audit's probe.
    const turnId = 'background-report';
    await vendor.replay!([
        { method: 'turn/started', params: { threadId: '$conversation', turn: { id: turnId, status: 'inProgress' } } },
        { method: 'item/agentMessage/delta', params: { threadId: '$conversation', turnId, itemId: 'report', delta: report } },
    ]);
    return () => vendor.replay!([
        { method: 'turn/completed', params: { threadId: '$conversation', turn: { id: turnId, status: 'completed' } } },
    ]);
}

const engines: ReadonlyArray<readonly [string, WithSimulatedEngine]> = [
    ['Codex', withCodexEngine], ['Claude', withClaudeEngine], ['OpenCode', withOpenCodeEngine], ['Pi', withPiEngine], ['Kilo', withKiloEngine],
];

describe.each(surfaces)('%s', surface => {
    describe.each(engines.filter(([agent]) => surface !== 'Run in a Session' || agent === 'Codex'))('%s', (agent, withEngine) => {
        const reports = agent === 'Codex' || agent === 'Claude';
        function active(run: (conversation: Conversation, vendor: SimulatedVendor, engine: SimulatedEngine) => Promise<void>, bounded = false) {
            return withEngine(engine => withConversation(surface, engine, async conversation => {
                await prompts(engine.vendor, first);
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(true), waiting);
                await run(conversation, engine.vendor, engine);
            }, bounded));
        }

        it('stops while an approval is open and answers the next message', () => active(async (conversation, vendor) => {
            const approval = vendor.askForTool({ name: 'Bash', input: { command: 'printf approved' } });
            void approval.catch(() => undefined);
            await vi.waitFor(() => expect(conversation.readOpenAsks()).toBe(1), waiting);
            await conversation.stop();
            await vi.waitFor(() => {
                expect(conversation.readWorking()).toBe(false);
                expect(conversation.readOpenAsks()).toBe(0);
            }, waiting);
            expect(vendor.stops).toBe(1);
            await conversation.send(second);
            await prompts(vendor, first, second);
            await finishAnswer(vendor, conversation, 'Answer after the approval was stopped.');
            await prompts(vendor, first, second);
        }));

        if (agent === 'Codex' || agent === 'Claude') for (const choice of messageChoices) {
            it(`answers once when a message arrives at an open approval and the person chooses ${choice}`, () => active(async (conversation, vendor, engine) => {
                const approval = vendor.askForTool({ name: 'Bash', input: { command: 'printf approved' } });
                void approval.catch(() => undefined);
                await vi.waitFor(() => expect(conversation.readOpenAsks()).toBe(1), waiting);
                const send = conversation.send(second, choice);
                void send.catch(() => undefined);
                const joinsTurn = choice === 'add to turn' && await canSteer(engine);
                if (choice !== 'stop and send') {
                    expect(conversation.readOpenAsks()).toBe(1);
                    await conversation.approve();
                    expect(await approval).toBe('allowed');
                    if (joinsTurn) {
                        await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(second)]), waiting);
                    } else {
                        await prompts(vendor, first);
                        await vendor.say('Answer to the original message.');
                        await vendor.finishTurn();
                    }
                }
                await send;
                await prompts(vendor, ...joinsTurn ? [first] : [first, second]);
                await finishAnswer(vendor, conversation, 'Answer to the overlapping message.');
                expect(conversation.readOpenAsks()).toBe(0);
                expect(vendor.stops).toBe(choice === 'stop and send' ? 1 : 0);
            }));
        }

        if (agent === 'Codex') {
            it('answers two waiting messages in order after one Stop', () => active(async (conversation, vendor) => {
                const queuedFirst = conversation.send(second, 'wait for turn');
                const queuedSecond = conversation.send(third, 'wait for turn');
                void Promise.allSettled([queuedFirst, queuedSecond]);
                await prompts(vendor, first);
                await conversation.stop();
                await prompts(vendor, first, second);
                await vendor.say('Answer to the first waiting message.');
                await vendor.finishTurn();
                await prompts(vendor, first, second, third);
                await Promise.all([queuedFirst, queuedSecond]);
                await finishAnswer(vendor, conversation, 'Answer to the second waiting message.');
                expect(vendor.stops).toBe(1);
            }));
        }

        if (reports && surface !== 'Run in a Session' && !(surface === 'Session' && agent === 'Codex')) for (const choice of choices.filter(choice => choice !== 'add to turn' || surface === 'background Run')) {
            const fault = surface === 'background Run';
            (fault ? it.fails : it)(`autonomous report, then ${choice}${fault ? ' [open fault 44]' : ''}`, () => active(async (conversation, vendor) => {
                if (agent === 'Claude') {
                    const { frames } = claudeBackground.steps[0]!;
                    await vendor.replay!(frames.filter(frame =>
                        (frame.type === 'system' && frame.subtype === 'task_started')
                        || (frame.type === 'assistant' && frame.message.content.some(block => block.type === 'tool_use'))
                        || (frame.type === 'user' && frame.message.content.some(block => block.type === 'tool_result'))));
                }
                await finishAnswer(vendor, conversation, 'The work is running in the background.');
                const finishReport = await beginReport(vendor, agent);
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(true), waiting);
                if (surface === 'Session') await vi.waitFor(() => expect(conversation.readTexts!()).toContain(report), waiting);
                if (choice === 'Stop') {
                    await conversation.stop();
                    await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting);
                    await prompts(vendor, first);
                } else {
                    const send = conversation.send(second, choice);
                    void send.catch(() => undefined);
                    if (choice !== 'stop and send') await finishReport();
                    await send;
                    await prompts(vendor, first, second);
                    await finishAnswer(vendor, conversation, 'Answer after the background report.');
                }
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting);
                expect(vendor.stops).toBe(choice === 'Stop' || choice === 'stop and send' ? 1 : 0);
                if (conversation.readTexts) await vi.waitFor(() => expect(conversation.readTexts!().filter(text => text.includes(report))).toEqual([report]), waiting);
            }));
        }

        if (agent === 'Codex') {
            it('settles when Stop crosses the vendor’s successful end', () => active(async (conversation, vendor) => {
                await vendor.say(partial);
                if (surface === 'Session') await vi.waitFor(() => expect(conversation.readTexts!()).toContain(partial), waiting);
                if (conversation.readStream) await vi.waitFor(() => expect(conversation.readStream!()).toContain(partial), waiting);
                await vendor.replay!(codexApproval.steps.flatMap(step => step.frames).filter(frame => frame.method === 'turn/completed'), true);
                await conversation.stop();
                await vi.waitFor(() => {
                    expect(conversation.readWorking()).toBe(false);
                    expect(conversation.readTurn()?.state).toBe('completed');
                    if (conversation.readTexts) expect(conversation.readTexts().filter(text => text.includes(partial)))
                        .toEqual([surface === 'Session' ? partial : `${partial}\n\nThe sample command finished.`]);
                    else if (surface === 'background Run') {
                        expect(conversation.readTurn()?.result).toEqual({ kind: 'text', value: `${partial}\n\nThe sample command finished.` });
                    }
                }, waiting);
                expect(vendor.stops).toBe(1);
                await conversation.send(second);
                await prompts(vendor, first, second);
                await finishAnswer(vendor, conversation, 'Answer after the crossed Stop.');
            }));
        }

        if (reports && surface === 'background Run') {
            if (agent === 'Codex') it('keeps already written output when Stop cancels a response', () => active(async (conversation, vendor) => {
                await vendor.say(partial);
                await vi.waitFor(() => expect(conversation.readStream!()).toContain(partial), waiting);
                await conversation.stop();
                await vi.waitFor(() => expect(conversation.readTurn()?.state).toBe('cancelled'), waiting);
                expect(conversation.readTurn()?.result).toEqual({ kind: 'text', value: partial });
                expect(vendor.stops).toBe(1);
            }));

            it('settles as cancelled when Stop reaches a one-task Run', () => active(async (conversation, vendor) => {
                await conversation.stop();
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting);
                expect(vendor.stops).toBe(1);
                expect(conversation.readTurn()?.state).toBe('cancelled');
            }, true));
        }
    });
});
