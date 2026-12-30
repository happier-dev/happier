import { expect, it, vi } from 'vitest';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { applyTranscriptObservationMetadata } from '@happier-dev/session-core/messages';
import { normalizeRawMessages, type RawRecord } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';

import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';
import { withClaudeEngine } from './claude';
import { withMuseEngine } from './muse';
import { withDroidEngine, withRecordedKiloEngine } from './acp';
import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import native from './recordings/durable-command-rows.json';
import claudeMcp from './recordings/claude-background-mcp.conversation.json';
import droidStop from './recordings/droid-stop.conversation.json';
import type { WithSimulatedEngine } from './types';

// Native presentation boundaries only. The App tool header, renderer, Find
// registry and detached-output reader below operate on the real stored rows.
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());
installVitestRnShim();

const { resolveToolErrorSummary } = await import('../../../../ui/sources/components/tools/shell/presentation/resolveToolErrorSummary');
const { projectBashDisplayText } = await import('../../../../ui/sources/components/tools/renderers/system/BashView');
const { projectToolFindText } = await import('../../../../ui/sources/components/tools/renderers/core/toolDisplayText');
const { openPlainToolOutput, readSessionToolOutputResult } = await import('../../../../ui/sources/sync/api/session/sessionToolOutput');

const diagnostic = "ls: cannot access 'W11_missing_file': No such file or directory";
const piFullDiagnostic = `${diagnostic}\nadditional command output`;
const command = 'ls W11_missing_file';

// The approved command shapes are wire captures. Where no failed-command wire was retained,
// replay the diagnostic and exit code observed in WALK11 with the captured vendor's field layout.
const openCodeFailure = structuredClone(native.openCodeSuccess);
Object.assign(openCodeFailure[1]!.data, {
  input: { command: 'ls W11_OC_missing_file', description: 'List the missing file' },
});
const openCodeDiagnostic = "ls: cannot access 'W11_OC_missing_file': No such file or directory";
const openCodeFailedFrames = [
  ...openCodeFailure.slice(0, 2),
  {
    type: 'session.tool.failed',
    data: {
      sessionID: '$conversation', assistantMessageID: '$assistant', id: openCodeFailure[0]!.data.id,
      error: { type: 'tool.execution', message: openCodeDiagnostic },
      metadata: { exit: 2 },
      executed: true,
    },
  },
];
const piFailure = structuredClone(native.pi);
Object.assign(piFailure[0]!, { args: { command } });
Object.assign(piFailure[1]!, { isError: true, result: {
  ...native.pi[1]!.result,
  content: [{ type: 'text', text: piFullDiagnostic }],
  structuredContent: { ...native.pi[1]!.result?.structuredContent, output: piFullDiagnostic, exit_code: 2 },
} });
const kiloFailure = structuredClone(native.kilo);
Object.assign(kiloFailure[1]!.update, { title: command, rawInput: { command, cwd: '$workspace' } });
Object.assign(kiloFailure[2]!.update, {
  content: [{ type: 'content', content: { type: 'text', text: diagnostic } }],
  rawOutput: { ...native.kilo[2]!.update.rawOutput, output: diagnostic,
    metadata: { ...native.kilo[2]!.update.rawOutput?.metadata, output: diagnostic, exit: 2 } },
});

const claudeFailure = structuredClone(native.claude);
Object.assign(claudeFailure[0]!.message.content[0]!, { input: { command } });
Object.assign(claudeFailure[1]!.message.content[0]!, { content: 'Error: Exit code 2', is_error: true });
const claudeFailureOutput = 'Error: Exit code 2\n' + diagnostic;
Object.assign(claudeFailure[1]!, { tool_use_result: claudeFailureOutput });
const claudeStdout = 'native complete stdout\nadditional command output';
const claudeStderr = 'native stderr';
const claudeSuccess = structuredClone(native.claude);
Object.assign(claudeSuccess[1]!.message.content[0]!, { content: 'short native preview' });
Object.assign(claudeSuccess[1]!.tool_use_result!, { stdout: claudeStdout, stderr: claudeStderr });
const museXmlOutput = '<a><output>x</output> rest</a>\n<return-code>1</return-code>';
const museSuccess = structuredClone(native.museSuccess);
Object.assign(museSuccess[1]!.params.item, { visibleOutput: museXmlOutput });

const [droidCall, droidRunning, droidFinished] = droidStop.steps.flatMap(step =>
  step.frames.flatMap(frame => frame.params && 'update' in frame.params && frame.params.update &&
    frame.params.update.sessionUpdate.startsWith('tool_call') ? [frame.params.update] : []));
const droidRawOutput = 'Droid raw command output';
const droidContentOutput = 'Droid command output present only in ACP content';
const textBlock = (text: string) => ({ type: 'content', content: { type: 'text', text } });

const withEngine: Record<string, WithSimulatedEngine> = {
  opencode: run => withOpenCodeEngine(run, 'managed-v2'),
  pi: withPiEngine,
  claude: run => withClaudeEngine(run),
  muse: withMuseEngine,
  droid: withDroidEngine,
  kilo: withRecordedKiloEngine((_env, _mode, prompt) =>
    [...(prompt === 'success' ? native.kilo : kiloFailure), { stopReason: 'end_turn' }]),
};

it.each([
  { agent: 'opencode', success: true, text: 'made', recordedLine: 'made\n', reason: null },
  { agent: 'opencode', success: false, text: openCodeDiagnostic, reason: openCodeDiagnostic },
  { agent: 'pi', success: true, text: 'made', recordedLine: 'made\n', reason: null },
  { agent: 'pi', success: false, text: piFullDiagnostic, reason: 'Command exited with code 2' },
  { agent: 'kilo', success: true, text: 'made', recordedLine: 'made\n', reason: null },
  { agent: 'droid', success: true, text: droidRawOutput, extraText: droidContentOutput, reason: null },
  { agent: 'droid', success: true, text: 'a\nb', scenario: 'raw-output-covers-progress', reason: null },
  { agent: 'droid', success: true, text: 'ab', scenario: 'stdout-from-blocks', reason: null },
  { agent: 'droid', success: true, text: '10 files changed\n0', scenario: 'distinct-supplemental-blocks', reason: null },
  { agent: 'kilo', success: false, text: diagnostic, reason: null },
  { agent: 'claude', success: true, text: claudeStdout, reason: null, extraText: claudeStderr },
  { agent: 'claude', success: false, text: claudeFailureOutput, reason: 'Exit code 2' },
  { agent: 'muse', success: true, text: museXmlOutput, reason: null },
  { agent: 'muse', success: false, text: native.museFailure[1]!.params.item.visibleOutput!,
    reason: native.museFailure[1]!.params.item.failureReason! },
])('$agent separates the command body from its durable transcript rows (success=$success, scenario=$scenario)', async ({ agent, success, text, reason, extraText, recordedLine, scenario }) => {
  await runInHostedSessionScope({ environment: {} }, async () => withEngine[agent]!(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const fixture = await home.createSession(success ? 'success' : 'failure', {
        enqueueViaAccountHttp: true,
        metadata: { path: engine.cwd },
      });
      try {
        const session = await openSession(engine, null, undefined, undefined, fixture);
        try {
          if (agent === 'droid') {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
            const sendLive = vi.spyOn(fixture.client, 'sendAgentMessageEphemeral');
            const liveText = scenario === 'raw-output-covers-progress' ? 'a' : 'Droid live command output';
            try {
              engine.vendor.acp!.notify('session/update', droidCall!);
              engine.vendor.acp!.notify('session/update', {
                ...droidRunning!,
                rawOutput: undefined,
                content: [textBlock(liveText)],
              });
              await vi.waitFor(() => {
                expect(sendLive).toHaveBeenCalledWith(
                  expect.anything(),
                  expect.objectContaining({ type: 'tool-call', callId: 'recorded-1_1', input: expect.objectContaining({
                    _acp: expect.objectContaining({ content: [{ type: 'text', text: liveText }] }),
                  }) }),
                  expect.anything(),
                );
              }, { timeout: 15_000 });
              const page = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage());
              const durableCall = page.messages.find(row => row.content.t === 'plain' &&
                JSON.stringify(row.content.v).includes('recorded-1_1'));
              expect(durableCall).toBeDefined();
              expect(JSON.stringify(durableCall)).not.toContain(JSON.stringify(liveText));
            } finally {
              sendLive.mockRestore();
            }
            engine.vendor.acp!.notify('session/update', {
              sessionUpdate: 'tool_call_update',
              toolCallId: droidFinished!.toolCallId,
              status: 'completed',
              ...(scenario === 'raw-output-covers-progress' ? { rawOutput: text }
                : scenario === 'stdout-from-blocks' ? { content: [textBlock('a'), textBlock('b')] }
                  : scenario === 'distinct-supplemental-blocks'
                    ? { rawOutput: { exitCode: 0 }, content: [textBlock('10 files changed'), textBlock('0')] }
                    : { rawOutput: droidRawOutput, content: [textBlock(droidContentOutput)] }),
            });
          } else if (agent !== 'kilo') {
            await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
            const frames = agent === 'opencode'
              ? (success ? native.openCodeSuccess : openCodeFailedFrames)
              : agent === 'claude' ? (success ? claudeSuccess : claudeFailure)
              : agent === 'muse' ? (success ? museSuccess : native.museFailure)
              : (success ? native.pi : piFailure);
            await engine.vendor.replay!(frames);
            if (agent === 'pi') await engine.vendor.finishTurn();
          }

          const { rows, tool } = await vi.waitFor(async () => {
            const rows = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage()).messages;
            expect(rows.filter(row => row.toolOutputPart !== undefined)).toEqual([]);
            const ordered = [...rows].sort((a, b) => a.seq - b.seq);
            const normalized = normalizeRawMessages(ordered.flatMap(row => row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
              raw: row.content.v as RawRecord, messageRole: row.messageRole ?? undefined,
            }] : []));
            for (const message of normalized) applyTranscriptObservationMetadata(message, ordered.find(row => row.id === message.id));
            const tools = reducer(createReducer(), normalized).messages.flatMap(message => message.kind === 'tool-call' ? [message.tool] : []);
            expect(tools).toHaveLength(1);
            expect(tools[0]?.state).toBe(reason ? 'error' : 'completed');
            return { rows, tool: normalizeToolCallForRendering(tools[0]!) };
          }, { timeout: 15_000 });
          // Confirm Home saw the recorded OpenCode tool event before the simulator ends its turn.
          if (agent !== 'pi' && agent !== 'kilo') await engine.vendor.finishTurn();

          expect(tool.toolOutputAvailability).toEqual({ status: 'available' });
          const resultRow = rows.find(row => row.id === tool.toolOutputMessageId);
          if (!resultRow) throw new Error('Expected the projected tool to name its durable result row');
          const [exact] = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage(
            new URLSearchParams({ messageId: resultRow.id, scope: 'all', includeToolOutput: 'true' }),
          )).messages;
          if (!exact || exact.content.t !== 'plain') throw new Error('Expected an exact plaintext tool result');
          const shell = exact.content.v;
          const details = readSessionToolOutputResult(shell, openPlainToolOutput(fixture.sessionId, exact, shell),
            tool.sourceToolId ?? tool.id);
          expect(details.status).toBe('available');
          if (details.status !== 'available') throw new Error('Expected to open the detached command output');

          const textOf = (blocks: ReturnType<typeof projectBashDisplayText>) => blocks
            .filter(block => block.kind === 'toolBody' && !block.id.startsWith('tool-command'))
            .map(block => block.text)
            .join('\n').trimEnd();
          const detailsText = textOf(projectBashDisplayText({ ...tool, result: details.result, toolOutputAvailability: undefined }));
          if (scenario) expect.soft(detailsText).toBe(text);
          else if (agent === 'droid') expect.soft(detailsText.split('\n')).toContain(text);
          else expect.soft(detailsText.split('\n').slice(0, text.split('\n').length).join('\n')).toBe(text);
          if (extraText) expect.soft(detailsText).toContain(extraText);
          expect.soft(resolveToolErrorSummary(tool)).toBe(reason);
          const stored = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage()).messages;
          for (const row of stored) {
            if (row.content.t !== 'plain') throw new Error('Expected an ordinary plaintext row');
            const value = row.content.v as { content?: { data?: { output?: Record<string, unknown> } } };
            const serialized = JSON.stringify(value, (key, field) =>
              row.id === resultRow.id && key === 'errorMessage' && field === reason ? undefined : field);
            if (row.id === resultRow.id) expect.soft(value.content?.data?.output?.errorMessage).toBe(reason ?? undefined);
            for (const line of [...(recordedLine ? [recordedLine] : text.split('\n')), extraText]) {
              if (line && /[a-z]/i.test(line)) {
                const encoded = JSON.stringify(line);
                const needle = agent === 'droid' && scenario ? encoded : encoded.slice(1, -1);
                expect.soft(serialized, 'stored row ' + row.seq).not.toContain(needle);
              }
            }
          }
          if (agent === 'claude' && success) {
            expect.soft(exact.toolOutputPart).toMatchObject({ t: 'plain', v: { fields: { output: claudeStdout } } });
          }
          const shellFind = textOf(projectToolFindText(tool));
          if (reason) expect.soft(shellFind).toContain(reason);
          else expect.soft(shellFind).not.toContain(text);
          if (text !== reason) expect.soft(shellFind).not.toContain(text);
          const loadedFind = textOf(projectToolFindText(tool, { loadedToolOutput: details }));
          expect(loadedFind).toContain(text);
        } finally {
          await session.dispose();
        }
      } finally {
        await fixture.close();
      }
    } finally {
      await home.close();
    }
  }));
});

it('opens the detached stdout from the settled OpenCode V2 background shell card', async () => {
  await runInHostedSessionScope({ environment: {} }, async () => withOpenCodeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const fixture = await home.createSession('Run a background command', {
        enqueueViaAccountHttp: true,
        metadata: { path: engine.cwd },
      });
      try {
        const session = await openSession(engine, null, undefined, undefined, fixture);
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
          const callId = engine.vendor.launchBackgroundShell('echo SHELL_FIRST; echo SHELL_LAST');
          const stdout = 'SHELL_FIRST\nSHELL_LAST\n';
          await engine.vendor.say('The shell has started.');
          await engine.vendor.finishTurn();
          const readPage = async (query?: URLSearchParams) =>
            SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage(query)).messages;
          await vi.waitFor(async () => {
            const rows = await readPage();
            expect(rows.some(row => row.content.t === 'plain' && JSON.stringify(row.content.v).includes(callId))).toBe(true);
          }, { timeout: 15_000 });
          engine.vendor.finishBackgroundShell(callId, { state: 'completed', exit: 0, output: stdout }, 'wake');
          await engine.vendor.say('The shell has finished.');
          await engine.vendor.finishTurn();

          const tool = await vi.waitFor(async () => {
            const rows = await readPage();
            const normalized = normalizeRawMessages(rows.flatMap(row => row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
              raw: row.content.v as RawRecord, messageRole: row.messageRole ?? undefined,
            }] : []));
            for (const message of normalized) applyTranscriptObservationMetadata(message, rows.find(row => row.id === message.id));
            const tools = reducer(createReducer(), normalized).messages.flatMap(message =>
              message.kind === 'tool-call' && message.tool.id === callId ? [message.tool] : []);
            expect(tools).toMatchObject([{
              state: 'completed',
              result: { metadata: { status: 'completed', exit: 0 } },
              toolOutputAvailability: { status: 'available' },
            }]);
            return tools[0]!;
          }, { timeout: 15_000 });
          expect(tool.toolOutputMessageId).toBeDefined();
          const [row] = await readPage(new URLSearchParams({
            messageId: tool.toolOutputMessageId!, scope: 'all', includeToolOutput: 'true',
          }));
          if (row?.content.t !== 'plain') throw new Error('Expected the settled command row');
          const shell = row.content.v;
          const details = readSessionToolOutputResult(shell, openPlainToolOutput(fixture.sessionId, row, shell), callId);
          expect(details).toMatchObject({ status: 'available', result: { stdout } });
        } finally {
          await session.dispose();
        }
      } finally {
        await fixture.close();
      }
    } finally {
      await home.close();
    }
  }, 'managed-v2'));
});

it('projects the WALK19 Claude MCP failure from the stored tool row', async () => {
  // Retain the recorded MCP call and result frame. Substitute the failure fields from WALK19.
  const reason = 'connection refused by sample store';
  const frames = claudeMcp.steps[0]!.frames;
  const call = frames.find(frame => frame.message?.content.some(part => part.type === 'tool_use'))!;
  const result = frames.find(frame => frame.message?.content.some(part => part.type === 'tool_result'))!;
  const block = result.message!.content[0]!;
  const failedResult = {
    ...result,
    message: { ...result.message, content: [{ ...block, content: reason, is_error: true }] },
    tool_use_result: {
      content: `Error: ${reason}`,
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'files' } },
    },
  };
  await runInHostedSessionScope({ environment: {} }, async () => withClaudeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const fixture = await home.createSession('Run the export tool', {
        enqueueViaAccountHttp: true,
        metadata: { path: engine.cwd },
      });
      try {
        const session = await openSession(engine, null, undefined, undefined, fixture);
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
          await engine.vendor.replay!([call, failedResult]);
          await engine.vendor.finishTurn();
          const tool = await vi.waitFor(async () => {
            const rows = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage()).messages;
            const messages = normalizeRawMessages([...rows].sort((a, b) => a.seq - b.seq).flatMap(row => row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt, raw: row.content.v as RawRecord,
            }] : []));
            const row = reducer(createReducer(), messages).messages.find(message => message.kind === 'tool-call');
            expect(row?.kind === 'tool-call' && row.tool.state).toBe('error');
            if (row?.kind !== 'tool-call') throw new Error('Expected the stored MCP call');
            return row.tool;
          }, { timeout: 15_000 });
          expect(tool.result).toMatchObject({ content: reason, tool_use_result: failedResult.tool_use_result });
          expect(resolveToolErrorSummary(tool)).toBe(reason);
          expect(projectToolFindText(tool).filter(({ text }) => text.includes(reason)).map(({ text }) => text)).toEqual([reason]);
        } finally {
          await session.dispose();
        }
      } finally {
        await fixture.close();
      }
    } finally {
      await home.close();
    }
  }));
});
