import { resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents/runtimeResolution';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { PLUGIN_MANIFEST as OPEN_CODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { deriveSubAgentSidechainSubagents } from '@happier-dev/session-core/transcript';
import { applyReducedMessages, type OrderedTranscript } from '@happier-dev/session-core/transcript/orderedMessages';
import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import { pageOpenCodeTranscript } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/pageTranscript';
import { resolveToolTranscriptSidechainId } from '../../../../ui/sources/components/tools/shell/views/resolveToolTranscriptSidechainId';
import { describe, expect, it, vi } from 'vitest';

import { describeEngine, describeEngineEffort } from './engineContract';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { configuration, reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { withTempDir } from '@/testkit/fs/tempDir';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliRuntimeDescriptor';
import { createDeclaredAgentCliSystemToolService } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { projectPluginSystemToolContributions } from '@/plugins/runtime/exec/system/tools/definitions';
import { createPluginExecSystemToolResolver } from '@/plugins/runtime/exec/system/tools/resolveGrant';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createRunParentSession, ENGINE_MACHINE_ID, openSession, startRun, withRuntimeObserver } from './host';
import { withOpenCodeEngine, type OpenCodeVendor } from './opencode';
import helperApproval from './recordings/opencode-helper-approval.conversation.json';
import v1Retry from './recordings/opencode-v1-retry.json';
import twoThoughts from './recordings/opencode-two-thoughts.json';
import type { SimulatedEngine } from './types';

const withOpenCodeV2Engine: typeof withOpenCodeEngine = run => withOpenCodeEngine(run, 'managed-v2');
describeEngine('OpenCode', withOpenCodeEngine, undefined, withOpenCodeEngine, { name: 'V2', withEngine: withOpenCodeV2Engine });
describeEngineEffort('OpenCode V2', withOpenCodeV2Engine, 'default');

describe.each([['Session', openSession], ['Run', startRun]] as const)('explicit OpenCode V2 in a %s', (_surface, start) => {
  it.each(['usual install', 'Happier install', 'daemon override'] as const)('sends from a program in the %s', source =>
    withTempDir('happier-opencode-daemon-', async root => {
      const manifest = PluginManifestV2Schema.parse(OPEN_CODE_MANIFEST);
      const agent = manifest.contributes.agents[0];
      if (!agent?.cli || !agent.catalog?.agentCliSystemTool) throw new Error('Expected the OpenCode CLI binding');
      const runtimeSpec = projectNativeAgentCliRuntimeDescriptor({
        agentId: agent.id, pluginId: manifest.id, title: agent.title, cli: agent.cli,
      });
      const windows = process.platform === 'win32';
      const processEnv = { HOME: root, USERPROFILE: root, HAPPIER_HOME_DIR: root,
        PATH: root, HAPPIER_OPENCODE_PATH: '', PATHEXT: '.EXE;.CMD' };
      const bin = source === 'usual install' ? join(root, '.opencode', 'bin')
        : source === 'Happier install' ? dirname(resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv }))
          : join(root, 'outside-path');
      await mkdir(bin, { recursive: true });
      const wrapper = writeExecutableShimSync({
        dir: bin, fileName: windows ? 'opencode.cmd' : 'opencode',
        contents: windows ? '@echo off\r\necho 2.6.7\r\n' : '#!/bin/sh\nprintf "2.6.7\\n"\n',
      });
      if (source === 'daemon override') processEnv.HAPPIER_OPENCODE_PATH = wrapper;
      const definitions = projectPluginSystemToolContributions(manifest.contributes.systemTools);
      const systemTools = createDeclaredAgentCliSystemToolService({
        agentId: agent.id, localAgentId: agent.id, binding: agent.catalog.agentCliSystemTool,
        runtimeSpec, definitions, processEnv,
        delegate: createPluginExecSystemToolResolver({ definitions, baseEnv: processEnv, registerGrant() {} }),
      });
      const hostExec = createStablePluginExecService({
        systemTools, signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        async resolveExecutable() { throw new Error('The vendor fixture runs only the declared version command'); },
        async resolvePath() { throw new Error('Expected an absolute working directory'); },
      });
      await withOpenCodeEngine(async engine => {
        const conversation = await start(engine, 'First message');
        try {
          const outcome = conversation.outcome();
          await Promise.race([
            outcome.then(value => expect(value).toEqual(COMPLETED)),
            vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1)),
          ]);
          await engine.vendor.say('Ready to answer.');
          await engine.vendor.finishTurn();
          expect(await outcome).toEqual(COMPLETED);
        } finally {
          await conversation.dispose();
        }
      }, 'managed-v2', { executable: 'opencode', shape: 'preview', exec: {
        systemTools: hostExec.systemTools,
        async run({ executable, args = [] }, options) {
          if (executable.kind !== 'systemTool' || args.join(' ') !== '--version') throw new Error('Expected the declared version command');
          const { launch } = await systemTools.resolve({ toolId: executable.id, purpose: 'OpenCode engine fixture' });
          expect(launch.executablePath).toBe(wrapper);
          const { stdout, stderr } = await execFileWithDeadline(launch.executablePath, args, {
            cwd: root, env: processEnv, signal: options?.signal, encoding: 'utf8', shell: windows,
          });
          return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new TextEncoder().encode(String(stdout)), stderr: new TextEncoder().encode(String(stderr)),
            stdoutTruncated: false, stderrTruncated: false };
        },
      } });
    }),
  );
});

it.each([
  { version: 'v1', withEngine: withOpenCodeEngine, mode: 'read-only' },
  { version: 'v1', withEngine: withOpenCodeEngine, mode: 'plan' },
  { version: 'v2', withEngine: withOpenCodeV2Engine, mode: 'read-only' },
  { version: 'v2', withEngine: withOpenCodeV2Engine, mode: 'plan' },
] as const)('decides OpenCode $version workspace requests in $mode', ({ withEngine, mode }) => withEngine(async engine => {
  const session = mode === 'plan'
    ? await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Inspect the workspace')
    : await openSession(engine, 'Inspect the workspace', undefined, undefined, undefined, mode);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await expect(engine.vendor.askForTool({ name: 'Bash', input: { command: 'ls' } })).resolves.toBe('allowed');
    await expect(engine.vendor.askForTool({ name: 'Write', input: { filePath: 'sample', content: 'one' } }))
      .resolves.toBe('refused');
    expect(session.asked).toBe(0);
  } finally { await session.dispose(); }
}));

describe.each([
  { executable: 'opencode', shape: 'release' },
  { executable: 'opencode2', shape: 'release' },
  { executable: 'opencode', shape: 'preview' },
  { executable: 'opencode2', shape: 'preview' },
  { executable: 'opencode', shape: 'v1' },
] as const)('managed $executable with $shape readiness', startup => {
  const withStartup = (run: Parameters<typeof withOpenCodeEngine>[0]) =>
    withOpenCodeEngine(run, startup.shape === 'v1' ? 'managed' : 'managed-v2', startup);

  it.each([['Session', openSession], ['Run', startRun]] as const)('answers the first message in a %s', (_surface, start) =>
    withStartup(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        const outcome = conversation.outcome();
        await Promise.race([
          outcome.then(value => expect(value).toEqual(COMPLETED)),
          vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1)),
        ]);
        await engine.vendor.say('Ready to answer.');
        await engine.vendor.finishTurn();
        expect(await outcome).toEqual(COMPLETED);
        expect(conversation.shown()).toContain('Ready to answer.');
      } finally {
        await conversation.dispose();
      }
    }));

  it('starts the managed Browse server', () => withStartup(async ({ vendor }) => {
    expect(await vendor.startManagedBrowse()).toMatchObject({ state: 'healthy' });
  }));
});

it.each([['Session', openSession], ['Run', startRun]] as const)(
  'uses the configured OpenCode 1 inventory for the first %s answer',
  (surface, start) => withOpenCodeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      expect(engine.vendor.prompts[0]?.model).toBe(engine.model);
      await engine.vendor.say('Ready to answer.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('Ready to answer.');
      expect(engine.vendor.inventoryRequests).toHaveLength(surface === 'Session' ? 4 : 2);
      expect(new Set(engine.vendor.inventoryRequests)).toEqual(new Set(['/config/providers']));
    } finally {
      await conversation.dispose();
    }
  }),
);

async function readBackgroundShellCards(
  conversation: Pick<Awaited<ReturnType<typeof openSession>>, 'readAppTranscriptSources'>
    | Pick<Awaited<ReturnType<typeof startRun>>, 'readAppTranscript' | 'readRun'>,
  callId: string,
) {
  const { rows, agentState } = 'readAppTranscript' in conversation ? {
    rows: normalizeRawMessages((await conversation.readAppTranscript()).transcript?.messages.flatMap(row =>
      row.content.t === 'plain' ? [{
        id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
        messageRole: row.messageRole, sidechainId: row.sidechainId, raw: row.content.v,
      }] : []) ?? []),
    agentState: null,
  } : conversation.readAppTranscriptSources();
  const { messages } = reducer(createReducer(), rows, agentState);
  const sidechainId = 'readRun' in conversation ? conversation.readRun()?.sidechainId : undefined;
  const toolId = sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId: callId }) : callId;
  return messages.flatMap(message => message.kind === 'tool-call' && message.tool.id === toolId ? [message.tool] : []);
}

const startBackgroundShellRun = (engine: Parameters<typeof startRun>[0], text: string) =>
  startRun(engine, text, { delegate: true, provedStarter: true });

describe.each([['Session', openSession], ['Run', startBackgroundShellRun]] as const)('OpenCode V2 background shell in a %s', (_surface, start) => {
  it.each([
    { label: 'success', state: 'completed', exit: 0, cardState: 'completed', body: 'SHELL_DONE\n' },
    { label: 'nonzero exit', state: 'completed', exit: 7, cardState: 'error' },
    { label: 'cancellation', state: 'cancelled', exit: undefined, cardState: 'error' },
    { label: 'SIGTERM without exit', state: 'completed', exit: undefined, signal: 'SIGTERM', cardState: 'error' },
    {
      label: 'multiline command', state: 'completed', exit: 0, cardState: 'completed',
      command: 'printf "%s\\n" SHELL_FIRST_LINE # ">\nprintf "%s\\n" SHELL_SECOND_LINE',
      body: 'SHELL_FIRST_LINE\nSHELL_SECOND_LINE\n',
    },
  ] as const)('settles the original card after $label', result => withOpenCodeV2Engine(async engine => {
    const conversation = await start(engine, 'Launch a background command');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const callId = engine.vendor.launchBackgroundShell('command' in result ? result.command : 'echo SHELL_DONE');
      await engine.vendor.say('The shell has started.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      await vi.waitFor(async () => expect(await readBackgroundShellCards(conversation, callId)).toMatchObject([
        { result: { metadata: { status: 'running' } } },
      ]));
      const output = 'body' in result ? result.body : undefined;
      const signal = 'signal' in result ? result.signal : undefined;
      engine.vendor.finishBackgroundShell(callId, { state: result.state, exit: result.exit, signal, output });
      const stopped = signal !== undefined || result.state === 'cancelled';
      const [card] = await vi.waitFor(async () => {
        const cards = await readBackgroundShellCards(conversation, callId);
        expect(cards).toMatchObject([{ state: result.cardState, result: { metadata: {
          status: stopped ? 'cancelled' : result.state, ...(result.exit === undefined ? {} : { exit: result.exit }),
        } } }]);
        return cards;
      });
      if (output !== undefined) expect(card?.result).toMatchObject({ aggregated_output: output });
      if (stopped) expect(resolveToolStatusIndicatorKind(card!)).toBe('stopped');
    } finally { await conversation.dispose(); }
  }));
});

it('replays a shell result from OpenCode history into the same Session card after opening again', () => withOpenCodeV2Engine(async engine => {
  const first = await openSession(engine, 'Launch a background command');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const command = 'printf "%s\\n" HISTORY_FIRST\nprintf "%s\\n" HISTORY_LAST';
    const output = 'HISTORY_FIRST\nHISTORY_LAST\n';
    const callId = engine.vendor.launchBackgroundShell(command);
    await engine.vendor.say('The shell has started.');
    await engine.vendor.finishTurn();
    expect(await first.outcome()).toEqual(COMPLETED);
    await vi.waitFor(async () => expect(await readBackgroundShellCards(first, callId)).toMatchObject([
      { result: { metadata: { status: 'running' } } },
    ]));
    engine.vendor.finishBackgroundShell(callId, { state: 'completed', exit: 0, output }, 'history-only');
    const reopened = await first.reopen(null);
    try {
      await vi.waitFor(async () => expect(await readBackgroundShellCards(reopened, callId)).toMatchObject([
        { state: 'completed', result: { aggregated_output: output, metadata: { status: 'completed', exit: 0 } } },
      ]));
      expect(engine.vendor.syntheticPosts).toHaveLength(0);
      await reopened.send('What happened?');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      await engine.vendor.say('The shell finished.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toEqual(COMPLETED);
      expect(reopened.shown()).toContain('The shell finished.');
    } finally { await reopened.dispose(); }
  } finally { await first.dispose(); }
}));

it.each([
  { condition: 'approved', answer: 'approved' },
  { condition: 'denied', answer: 'denied' },
  { condition: 'read-only' },
  { condition: 'unknown starter' },
] as const)('keeps the fixed authority for a background shell wake in a retained Run ($condition)', scenario => withOpenCodeV2Engine(async engine => {
  const attached = createRunParentSession(engine);
  const run = await startRun(engine, 'Launch a background command', {
    attached,
    ...(scenario.condition === 'read-only' ? { permissionMode: 'read_only' } : {}),
    ...(scenario.condition !== 'unknown starter' ? {
      provedStarter: true,
      requestedBy: {
        requestRef: 'start-shell-run',
        requester: { serverId: 'home', accountId: 'fixture-account' },
        persona: { serverId: 'home', sessionId: attached.session.sessionId },
        origin: null,
      },
    } : {}),
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const shell = engine.vendor.launchBackgroundShell('echo SHELL_DONE');
    await engine.vendor.say('The shell has started.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toEqual(COMPLETED);

    engine.vendor.finishBackgroundShell(shell, { state: 'completed', exit: 0, output: 'SHELL_DONE\n' }, 'wake');
    const marker = join(engine.cwd, 'run-wake-write.txt');
    const permission = engine.vendor.askForTool({ name: 'Bash', input: { command: 'echo made > run-wake-write.txt' } },
      () => writeFile(marker, 'made\n'));
    if ('answer' in scenario) {
      expect(await Promise.race([
        vi.waitFor(() => expect(run.openAsks).toBe(1)).then(() => 'asked'),
        permission,
      ])).toBe('asked');
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await run.answer(scenario.answer);
      expect(await permission).toBe(scenario.answer === 'approved' ? 'allowed' : 'refused');
      expect(run.asked).toBe(1);
    } else {
      expect(await permission).toBe('refused');
      expect(run.asked).toBe(0);
    }
    if (scenario.condition === 'approved') {
      await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
    } else {
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(engine.vendor.prompts).toHaveLength(1);
  } finally { await run.dispose(); }
}));

it('replays a shell result from OpenCode history into the same Run card after host exit', () => withOpenCodeV2Engine(async engine => {
  const run = await startBackgroundShellRun(engine, 'Launch a background command');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const callId = engine.vendor.launchBackgroundShell('true');
    await engine.vendor.say('The shell has started.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toEqual(COMPLETED);
    await vi.waitFor(async () => expect(await readBackgroundShellCards(run, callId)).toMatchObject([
      { result: { metadata: { status: 'running' } } },
    ]));
    engine.vendor.finishBackgroundShell(callId, { state: 'completed', exit: 0 }, 'history-only');
    const reopened = await run.reopenAfterHostExit('What happened?');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      await engine.vendor.say('The shell finished.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toEqual(COMPLETED);
      await vi.waitFor(async () => expect(await readBackgroundShellCards(reopened, callId)).toMatchObject([
        { state: 'completed', result: { metadata: { status: 'completed', exit: 0 } } },
      ]));
    } finally { await reopened.dispose(); }
  } finally { await run.dispose(); }
}));

it('shows the OpenCode answer woken by a background shell without showing the internal message', () => withOpenCodeV2Engine(async engine => {
  const session = await openSession(engine, 'Launch two background commands');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const finished = engine.vendor.launchBackgroundShell('echo SHELL_DONE');
    const other = engine.vendor.launchBackgroundShell('sleep 5');
    await engine.vendor.say('The commands have started.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual(COMPLETED);
    engine.vendor.finishBackgroundShell(finished, { state: 'completed', exit: 0, output: 'SHELL_DONE\n' }, 'wake');
    await engine.vendor.say('One shell has finished.');
    await engine.vendor.finishTurn();
    await vi.waitFor(async () => {
      expect(await readBackgroundShellCards(session, finished)).toMatchObject([{ result: { metadata: { status: 'completed' } } }]);
      expect(await readBackgroundShellCards(session, other)).toMatchObject([{ result: { metadata: { status: 'running' } } }]);
      expect(session.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : []))
        .toContainEqual(expect.objectContaining({ type: 'text', text: 'One shell has finished.' }));
    });
    expect(session.shown()).not.toContain('<background-result');
    expect(engine.vendor.prompts).toHaveLength(1);
  } finally { await session.dispose(); }
}));

describe('OpenCode V2 background shell wake', () => {
  it.each([
    { name: 'allows the pending write after one explicit approval', answer: 'approved' },
    { name: 'refuses the pending write after one explicit denial', answer: 'denied' },
    { name: 'refuses a write after an independently limited turn', priorPermission: 'read-only' },
    { name: 'refuses a write in the current Plan mode', currentPermission: 'plan' },
    { name: 'refuses a write in the current Read-only mode', currentPermission: 'read-only' },
  ] as const)('$name', scenario => withOpenCodeV2Engine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null);
    try {
      await session.send('Launch a background command', 'priorPermission' in scenario ? scenario.priorPermission : undefined);
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const shell = engine.vendor.launchBackgroundShell('echo SHELL_DONE');
      await engine.vendor.say('The shell has started.');
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toEqual(COMPLETED);
      if ('currentPermission' in scenario) await session.choosePermission(scenario.currentPermission);

      engine.vendor.finishBackgroundShell(shell, { state: 'completed', exit: 0, output: 'SHELL_DONE\n' }, 'wake');
      const marker = join(engine.cwd, 'wake-write.txt');
      const permission = engine.vendor.askForTool({ name: 'Bash', input: { command: 'echo made > wake-write.txt' } },
        () => writeFile(marker, 'made\n'));
      const first = await Promise.race([
        vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
        permission,
      ]);
      if ('answer' in scenario) {
        expect(first).toBe('asked');
        const [request] = Object.values(session.pendingAsks);
        expect(request?.nativeChoices?.choices.map(choice => choice.id)).toEqual(expect.arrayContaining(['allow', 'deny']));
        expect(request?.nativeChoices?.choices.some(choice => choice.scope === 'session')).toBe(false);
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        await session.answer(scenario.answer);
        expect(await permission).toBe(scenario.answer === 'approved' ? 'allowed' : 'refused');
        expect(session.asked).toBe(1);
      } else {
        expect(first).toBe('refused');
        expect(session.asked).toBe(0);
      }
      if ('answer' in scenario && scenario.answer === 'approved') {
        await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
      } else {
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      }
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await session.dispose(); }
  }));

  it('refuses a write in a human prompt sent from OpenCode itself', () => withOpenCodeV2Engine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null);
    try {
      await session.send('Answer from Happier first');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say('The Happier turn is done.');
      await engine.vendor.startNativePromptAfterTurn('Write a file from OpenCode',
        async () => expect(await session.outcome()).toEqual(COMPLETED));
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));

      const marker = join(engine.cwd, 'native-prompt-write.txt');
      const permission = engine.vendor.askForTool({ name: 'Bash', input: { command: 'echo made > native-prompt-write.txt' } },
        () => writeFile(marker, 'made\n'));
      expect(await Promise.race([
        vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
        permission,
      ])).toBe('refused');
      expect(session.asked).toBe(0);
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await session.dispose(); }
  }));
});

it('ends the same OpenCode background shell card after restart and queues one notice for the next turn', () => withOpenCodeV2Engine(async engine => {
  const first = await openSession(engine, 'Start an ongoing command');
  const notice = 'The background command you started earlier ended when OpenCode was restarted. Its result will not arrive.';
  const readShellResults = (conversation: Awaited<ReturnType<typeof openSession>>, callId: string) =>
    conversation.readAppTranscriptSources().rows.filter(row => row.role === 'agent'
      && row.content.some(content => content.type === 'tool-result' && content.tool_use_id === callId));
  const readShellCards = (conversation: Awaited<ReturnType<typeof openSession>>, callId: string) => {
    const { rows, agentState } = conversation.readAppTranscriptSources();
    const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
    return messages.flatMap(message => message.kind === 'tool-call' && message.tool.id === callId ? [message.tool] : []);
  };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const callId = engine.vendor.launchBackgroundShell('sleep 300');
    await engine.vendor.say('The command has started.');
    await engine.vendor.finishTurn();
    expect(await first.outcome()).toEqual(COMPLETED);
    await vi.waitFor(() => expect(readShellCards(first, callId)).toHaveLength(1));
    expect(readShellResults(first, callId)).toHaveLength(1);
    const originalLocalId = readShellResults(first, callId)[0]?.localId;

    const reopened = await first.reopen(null);
    try {
      await vi.waitFor(() => expect(readShellCards(reopened, callId)).toMatchObject([
        { state: 'error', result: { errorCode: 'opencode_background_shell_restarted' } },
      ]));
      expect(engine.vendor.prompts).toHaveLength(1);
      expect(engine.vendor.syntheticPosts).toMatchObject([{ text: notice, resume: false }]);

      const onceMore = await reopened.reopen(null);
      try {
        expect(engine.vendor.prompts).toHaveLength(1);
        await onceMore.send('What happened to the command?');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        expect(engine.vendor.modelNotices).toEqual([notice]);
        expect(engine.vendor.syntheticPosts).toHaveLength(1);
        await engine.vendor.say('It ended.');
        await engine.vendor.finishTurn();
        expect(await onceMore.outcome()).toEqual(COMPLETED);
        expect(readShellResults(onceMore, callId).map(row => row.localId)).toEqual([originalLocalId]);
        const final = await onceMore.reopen(null);
        try {
          expect(readShellResults(final, callId).map(row => row.localId)).toEqual([originalLocalId]);
          expect(readShellCards(final, callId)).toMatchObject([
            { state: 'error', result: { errorCode: 'opencode_background_shell_restarted' } },
          ]);
          expect(engine.vendor.prompts).toHaveLength(2);
          expect(engine.vendor.syntheticPosts).toHaveLength(1);
        } finally { await final.dispose(); }
      } finally { await onceMore.dispose(); }
    } finally { await reopened.dispose(); }
  } finally { await first.dispose(); }
}));

it('settles an OpenCode V2 output limit with the partial result and accepts the next Run input', () => withOpenCodeV2Engine(async engine => {
  const run = await startRun(engine, 'First prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('Partial answer.');
    engine.vendor.finishV2AtOutputLimit();
    expect(await run.outcome()).toEqual({ status: 'completed', reason: 'The agent stopped at its output limit.' });
    // The Run saves its answer before it reports that it rests.
    await vi.waitFor(() => expect(run.readRun()).toMatchObject({
      status: 'running',
      turnInFlight: false,
      inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'Partial answer.' },
        error: { message: 'The agent stopped at its output limit.' },
      } },
    }));
    await run.send('Follow-up prompt');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    await engine.vendor.say('Complete answer.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toEqual(COMPLETED);
    expect(run.shown()).toContain('Complete answer.');
  } finally {
    await run.dispose();
  }
}));

it.each(['refused', 'completed'] as const)('shows a manual OpenCode 1 compaction that %s', outcome => withOpenCodeEngine(async engine => {
  const session = await openSession(engine, 'Keep this conversation for the summary.');
  const rows = () => session.readAppTranscriptSources().rows.flatMap(row =>
    row.role === 'event' && row.content.type === 'context-compaction' ? [row.content] : []);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say('Seed answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual(COMPLETED);
    if (outcome === 'refused') engine.vendor.rejectRequests('Private conversation in /home/person');
    await session.send('/compact');
    await vi.waitFor(() => expect(rows()).toMatchObject([
      { trigger: 'manual', phase: 'started' },
      outcome === 'refused'
        ? { trigger: 'manual', phase: 'failed', sanitizedErrorPreview: 'HTTP 400' }
        : { trigger: 'manual', phase: 'completed' },
    ]));
    expect(rows()[0]?.lifecycleId).toBe(rows()[1]?.lifecycleId);
    expect(session.shown()).not.toContain('Private conversation');
  } finally { await session.dispose(); }
}));

it('shows cancelled compaction when OpenCode V2 reports an interruption after Stop', () => withOpenCodeV2Engine(async engine => {
  const conversation = await openSession(engine, 'Answer after compacting.');
  const compactions = () => conversation.readAppTranscriptSources().rows.flatMap(row =>
    row.role === 'event' && row.content.type === 'context-compaction' ? [row.content] : []);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // OpenCode 2 reports the Stop as a typed compaction failure followed by execution.interrupted.
    const compaction = { sessionID: '$conversation', reason: 'auto' };
    await engine.vendor.replay!([{ type: 'session.compaction.started', properties: compaction }]);
    await vi.waitFor(() => expect(compactions()).toEqual([expect.objectContaining({ phase: 'started' })]));
    await engine.vendor.replay!([
      { type: 'session.compaction.failed', properties: { ...compaction, error: {
        type: 'compaction.interrupted', message: 'Compaction was interrupted',
      } } },
      { type: 'session.execution.interrupted', properties: { sessionID: '$conversation', reason: 'user' } },
    ], true);
    await conversation.stop();
    expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
    await vi.waitFor(() => expect(compactions()).toEqual([
      expect.objectContaining({ phase: 'started' }),
      expect.objectContaining({ phase: 'cancelled', lifecycleId: compactions()[0]?.lifecycleId }),
    ]));
  } finally { await conversation.dispose(); }
}));

it.each(['with idle', 'before idle'] as const)('carries the same recorded OpenCode V1 paragraphs through a Run (%s)', idle => withOpenCodeEngine(async engine => {
  const thoughtDeltas: string[] = [];
  const answerDeltas: string[] = [];
  const run = await startRun(engine, 'Reason twice and answer.', {
    observeMessage(message) {
      if (message.type === 'model-output' && message.textDelta !== undefined) answerDeltas.push(message.textDelta);
      if (message.type !== 'event' || message.name !== 'thinking') return;
      if (message.payload && typeof message.payload === 'object' && 'textDelta' in message.payload
        && typeof message.payload.textDelta === 'string') thoughtDeltas.push(message.payload.textDelta);
    },
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const output = [...twoThoughts.reasoning, ...twoThoughts.answer];
    const expectDeltas = () => {
      expect(thoughtDeltas.join('')).toBe('First thought.\n\nSecond thought.');
      expect(answerDeltas.join('')).toBe('Done.');
    };
    if (idle === 'before idle') {
      await engine.vendor.replay!(output);
      await vi.waitFor(expectDeltas, { timeout: 15_000 });
      await engine.vendor.replay!(twoThoughts.idle);
    } else {
      await engine.vendor.replay!([...output, ...twoThoughts.idle]);
    }
    expect(await run.outcome()).toEqual(COMPLETED);
    expectDeltas();
    expect(run.shown()).toContain('Done.');
  } finally {
    await run.dispose();
  }
}));

const COMPLETED = { status: 'completed', reason: '' };
it('reports a message stopped while an OpenCode 1 MCP server is starting', () => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const registration = vendor.holdNextMcpRegistration();
  const sendStarted = Promise.withResolvers<void>();
  const sessions = engine.runtime.sessions!;
  const open = new Proxy(sessions.open, {
    async apply(target, _receiver, input) {
      const session = await Reflect.apply(target, sessions, input);
      return { ...session, send: (...args: Parameters<AgentSessionRuntime['send']>) => {
        const result = session.send(...args);
        sendStarted.resolve();
        return result;
      } };
    },
  });
  const conversation = await openSession({
    ...engine,
    mcpServers: { slowly: { command: 'slowly' } },
    runtime: { ...engine.runtime, sessions: { ...sessions, open } },
  }, 'Stop this message');
  try {
    await Promise.all([registration.requested, sendStarted.promise]);
    await conversation.stop();
    registration.release();
    await vi.waitFor(() => {
      expect(conversation.shown()).toContain(INPUT_STOPPED_BEFORE_READ);
    }, { timeout: 5_000 });
    expect(vendor.prompts).toHaveLength(0);
    await conversation.send('Send this message');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.prompts[0]?.text).toMatch(/Send this message$/);
    await vendor.say('The next answer.');
    await vendor.finishTurn();
    await vi.waitFor(() => expect(conversation.readOutcomes().at(-1)).toEqual(COMPLETED));
  } finally {
    registration.release();
    await conversation.dispose();
  }
}, 'managed'));

const INPUT_REFUSAL = 'This message was not accepted: The attached file is not supported. Change it, then send again.';
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The same engine, whose message `text` brings an uploaded picture: `send` of the conversation takes only text. */
async function withPicture(engine: SimulatedEngine, text: string, recordRejection: (reason: string | undefined) => void, resultOnly = false): Promise<SimulatedEngine> {
  const path = '.happier/uploads/messages/input/picture.png';
  await mkdir(dirname(join(engine.cwd, path)), { recursive: true });
  await writeFile(join(engine.cwd, path), PICTURE);
  const image = { id: 'picture', kind: 'localImage', path, mimeType: 'image/png', sizeBytes: PICTURE.byteLength,
    sha256: createHash('sha256').update(PICTURE).digest('hex'), provenance: { kind: 'sessionAttachmentUpload' } };
  const attach = <T extends AgentSessionSendRequest>(request: T): T => request.input.text.includes(text)
    ? { ...request, input: { ...request.input, structuredInput: { v: 1, imageInputs: [image] } } } : request;
  const sessions = engine.runtime.sessions!;
  const open = new Proxy(sessions.open, {
    async apply(target, _receiver, input) {
      const runtime = await Reflect.apply(target, sessions, input);
      if ('runId' in input[0]) return { ...runtime, send: (request: AgentSessionSendRequest, options: unknown) => runtime.send(attach(request), options) };
      return {
        ...runtime,
        send: (request: AgentSessionSendRequest, options: unknown) => runtime.send(attach(request), options),
        watch: (listener: Parameters<AgentSessionRuntime['watch']>[0]) => runtime.watch((event: AgentSessionRuntimeEvent) => {
          if (event.kind === 'input-rejected') {
            recordRejection(event.diagnostic?.message);
            if (resultOnly) return;
          }
          listener(event);
        }),
      };
    },
  });
  return { ...engine, runtime: { ...engine.runtime, sessions: { ...sessions, open } } };
}

it('keeps the answer to a one-task Run when OpenCode rejects a waiting picture before accepting it', () => withOpenCodeEngine(async engine => {
  const followUp = 'Look at this picture';
  const run = await startRun(await withPicture(engine, followUp, () => undefined), 'First message', { bounded: true });
  const { vendor } = engine;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    vendor.refuseFiles('server');
    const sending = run.sendAppRun(followUp, undefined, { delivery: 'prompt' });
    const answer = 'The first message is answered.';
    await vendor.say(answer);
    await vendor.finishTurn();
    await expect(sending).resolves.toMatchObject({ ok: false, errorCode: 'opencode_input_rejected' });
    await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({ run: { status: 'succeeded' }, latestToolResult: answer });
    expect(vendor.refusedFiles).toBe(1);
    expect(vendor.prompts).toHaveLength(1);
  } finally {
    await run.dispose();
  }
}));

it.each([
  ['attached-stable', 401], ['attached-stable', 403], ['attached-v2', 401], ['attached-v2', 403],
] as const)('reports %s HTTP %s as an OpenCode server password refusal', (mode, status) =>
  withOpenCodeEngine(async engine => {
    const error = await openSession(engine, 'First message').then(async conversation => {
      await conversation.dispose();
      return null;
    }, (failure: unknown) => failure);

    const issue = classifyPrimarySessionRuntimeIssue({
      error, cause: 'session_error', provider: 'opencode', startupPhase: 'client_start',
    });
    expect(issue).toMatchObject({
      source: 'agent_session_error',
      failureCause: { code: 'opencode_server_auth_failed', httpStatus: status },
      sanitizedPreview: expect.stringMatching(/server.*password/i),
    });
    expect(engine.vendor.prompts).toHaveLength(0);
  }, mode, undefined, status));

it('reports connection refusal when the attached Stable server cannot be reached', () =>
  withOpenCodeEngine(async engine => {
    const error = await openSession(engine, 'First message').then(async conversation => {
      await conversation.dispose();
      return null;
    }, (failure: unknown) => failure);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    const issue = classifyPrimarySessionRuntimeIssue({
      error, cause: 'session_error', provider: 'opencode', startupPhase: 'client_start',
    });
    expect(projectRuntimeIssueForServer(issue)).toMatchObject({
      source: 'agent_session_error', code: 'agent_session_error',
      failureCause: { code: 'plugin_managed_service_unavailable' },
    });
    expect(engine.vendor.prompts).toHaveLength(0);
  }, 'attached-stable', undefined, 'connection-refused'));

it('answers the first V2 message using the configured attached-server URL and no Agent account', () =>
  withOpenCodeEngine(async engine => {
    const conversation = await openSession(engine, 'First message');
    try {
      const outcome = conversation.outcome();
      await Promise.race([
        outcome.then(value => expect(value).toEqual(COMPLETED)),
        vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1)),
      ]);
      await engine.vendor.say('An answer from attached OpenCode V2.');
      await engine.vendor.finishTurn();
      expect(await outcome).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('An answer from attached OpenCode V2.');
    } finally {
      await conversation.dispose();
    }
  }, 'attached-v2'));

describe.each([['Session', openSession], ['background Run', startRun]] as const)('OpenCode as a %s', (surface, start) => {
  it.each(['attached', 'managed'] as const)('answers the first message with %s dual-surface OpenCode 1.19.6', mode => withOpenCodeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      const outcome = conversation.outcome();
      await Promise.race([
        outcome.then(value => expect(value).toEqual(COMPLETED)),
        vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1)),
      ]);
      await engine.vendor.say('An answer from OpenCode 1.');
      await engine.vendor.finishTurn();
      expect(await outcome).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('An answer from OpenCode 1.');
    } finally {
      await conversation.dispose();
    }
  }, mode));
  it('stops a silent OpenCode and answers the next message in the same conversation', () => withOpenCodeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    const deadline = new AbortController();
    let restoreDeadline: (() => void) | undefined;
    let stop: Promise<void> | undefined;
    let release: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      // Reproduce the O5 follow-up: the existing prompt and every new HTTP request go silent.
      const frozen = vendor.freeze();
      release = frozen.release;
      const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
      const httpDeadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 60_000 ? deadline.signal : nativeTimeout(ms));
      restoreDeadline = () => httpDeadline.mockRestore();
      let stopDone = false;
      stop = conversation.stop().then(() => { stopDone = true; });
      void stop.catch(() => undefined);
      await frozen.stopRequested;
      expect(conversation.working).toBe(true);
      expect(stopDone).toBe(false);
      expect(vendor.running).toBe(1);
      deadline.abort(new DOMException('The operation timed out', 'TimeoutError'));
      await vi.waitFor(() => expect(stopDone).toBe(true), { timeout: 1_000 });
      expect(httpDeadline).toHaveBeenCalled();
      httpDeadline.mockRestore();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      // A Run settles its turn a moment before it is free again.
      await vi.waitFor(() => expect(conversation.working).toBe(false), { timeout: 15_000 });
      expect(vendor.running).toBe(0);
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      expect(vendor.prompts[1]).toMatchObject({ conversation: vendor.prompts[0]!.conversation, resumed: vendor.prompts[0]!.conversation });
      await vendor.say('Answer after Stop');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('Answer after Stop');
    } finally {
      restoreDeadline?.();
      release?.();
      await stop?.catch(() => undefined);
      await conversation.dispose();
    }
  }));

  it('keeps the next message running when the end of the stopped turn is reported late', () => withOpenCodeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.say('Half an answer');
      const nextAssistant = Promise.withResolvers<void>();
      vendor.holdStopEvents(nextAssistant.promise);
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      try {
        await vendor.releaseStopEvents();
        expect(conversation.working).toBe(true);
      } finally {
        nextAssistant.resolve();
      }
      await nextAssistant.promise;
      await vendor.say('The second answer');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('The second answer');
      expect(vendor.stops).toBe(1);
    } finally {
      await conversation.dispose();
    }
  }));

  it('settles when OpenCode aborts the assistant for the current prompt', () => withOpenCodeEngine(async engine => {
    const conversation = await start(engine, 'Current prompt');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      engine.vendor.abortV1Answer();
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringContaining('Aborted') });
    } finally {
      await conversation.dispose();
    }
  }));

  it('says that the sign-in failed when the provider refuses the key while the message is still being saved', () => withOpenCodeEngine(async engine => {
    engine.vendor.refuseKey();
    const { daemonSession } = engine.services.storage as PluginServices['storage'];
    const set: typeof daemonSession.set = async (...entry) => {
      await new Promise(resolve => setTimeout(resolve, 100));
      await daemonSession.set(...entry);
    };
    const conversation = await start({ ...engine, services: { ...engine.services, storage: { daemonSession: { ...daemonSession, set } } } }, 'First message');
    try {
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/provider rejected the credential/i) });
      expect(conversation.shown()).toContain('"httpStatus":401');
      expect(conversation.shown()).not.toContain('opencode_input_custody_unknown');
    } finally {
      await conversation.dispose();
    }
  }));

  it('says that the sign-in failed when the provider refuses the key for a slash command', () => withOpenCodeEngine(async engine => {
    engine.vendor.refuseKey();
    const conversation = await start(engine, '/review the last change');
    try {
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/provider rejected the credential/i) });
      expect(conversation.shown()).not.toContain('opencode_input_custody_unknown');
    } finally {
      await conversation.dispose();
    }
  }));

  it('shows the original model refusal when the catalog scope is unavailable', () => withOpenCodeEngine(engine => withTempDir('happier-engine-home-', async home => {
    const previousHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = home;
    reloadConfiguration();
    try {
      const connectionId = 'pc_router';
      await createProviderRuntimeStateStore({ happyHomeDir: configuration.happyHomeDir, machineId: ENGINE_MACHINE_ID }).update(state => ({ ...state, catalogs: [{
        key: { machineId: ENGINE_MACHINE_ID, connectionId, catalogFingerprint: 'catalog:v1:a', observationAuthorizationFingerprint: 'observation-authorization:v1:a' },
        state: { catalogObservationId: 'observation-a', snapshot: { models: [{ id: 'real/model', name: 'Real' }], observedAt: 10, stale: false }, staleProbeModels: [] },
        lastAccessedAt: 11 }] }));
      engine.vendor.rejectRequests('nope/nope-model is not a valid model ID');
      const conversation = await start({ ...engine, providerBinding: SessionProviderBindingMetadataV1Schema.parse({ v: 1, connectionId, contributionKey: null,
        connectionRevision: 1, model: { id: 'nope/nope-model', name: 'nope' }, protocol: 'openai-chat', materialization: 'spawnEnv',
        compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'binding',
        displaySnapshot: { providerName: 'Router', connectionName: 'My Router', connectionRole: 'named', connectionDisplayNameMode: 'custom' } }) }, 'First message');
      try {
        const { status, reason } = await conversation.outcome();
        expect(status).toBe('failed');
        expect(reason).toMatch(/nope\/nope-model is not a valid model ID$/u);
      } finally {
        await conversation.dispose();
      }
    } finally {
      if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previousHome;
      reloadConfiguration();
    }
  })));

  const refusalCases = [{ by: 'server' }, { by: 'model' },
    ...(surface === 'Session' ? [{ by: 'server' as const, resultOnly: true }] : [])] as const;
  for (const refusal of refusalCases) {
    const { by } = refusal;
    const resultOnly = 'resultOnly' in refusal;
    it(`takes plain messages after the ${by} refused one with a picture${resultOnly ? ' through its send result' : ''}`, () => withOpenCodeEngine(async engine => {
      const { vendor } = engine;
      const refusalReasons: Array<string | undefined> = [];
      const conversation = await start(await withPicture(engine, 'Look at this', reason => refusalReasons.push(reason), resultOnly), 'First message');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await vendor.say('Ready for the picture.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        vendor.refuseFiles(by);
        if (surface === 'background Run' && by === 'server') {
          await expect(conversation.send('Look at this')).rejects.toMatchObject({
            message: `opencode_input_rejected: ${INPUT_REFUSAL}`,
            cause: { nativeErrorReason: 'provider_rejected_before_acceptance' },
          });
        } else {
          await conversation.send('Look at this');
          const { status, reason } = await conversation.outcome();
          expect(status).toBe('failed');
          if (by === 'model') expect(reason).toContain('The attached file is not supported.');
        }
        if (surface === 'Session' && by === 'server') {
          expect(refusalReasons).toContainEqual(expect.stringContaining('The attached file is not supported.'));
          expect(conversation.shown()).toContain(`input rejected: ${INPUT_REFUSAL}`);
          expect(conversation.shown()).not.toContain('Provider session failed');
          expect(conversation.shown()).not.toContain('"type":"turn_failed"');
        }
        expect(vendor.refusedFiles).toBe(1);
        await conversation.send('Without a picture');
        await vi.waitFor(() => expect(vendor.prompts.at(-1)!.text).toContain('Without a picture'), { timeout: 5_000 });
        await vendor.say('Works again');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        expect(conversation.shown()).toContain('Works again');
        expect(vendor.prompts.at(-1)!.conversation).toBe(vendor.prompts[0]!.conversation);
      } finally {
        await conversation.dispose();
      }
    }));
  }
});

it('ends the whole background Run when its OpenCode process is silent', () => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'First message');
  let release: (() => void) | undefined;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    release = vendor.freeze().release;
    expect(await run.stopRun()).toMatchObject({ ok: true, status: 'cancelled' });
    await run.waitForRunTerminal();
    expect(run.working).toBe(false);
  } finally {
    release?.();
    await run.dispose();
  }
}));

it('releases the idle OpenCode service after its own Workflow ends', () => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const workflowRunId = 'c781def2-56d1-457b-8c3d-2826a58708e1';
  const accountId = 'workflow-requester';
  const run = await startRun(engine, 'First workflow step', { workflowRunId, accountId });
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await run.releaseCompletedWorkflowRuns(workflowRunId, accountId);
    expect(vendor.running).toBe(1);
    await vendor.say('Design candidate');
    await vendor.finishTurn();
    expect(await run.outcome()).toEqual(COMPLETED);
    await run.releaseCompletedWorkflowRuns(workflowRunId, 'another-account');
    expect(vendor.running).toBe(1);
    await run.releaseCompletedWorkflowRuns(workflowRunId, accountId);
    await vi.waitFor(() => expect(vendor.running).toBe(0), { timeout: 15_000 });
    expect(run.readRun()).toMatchObject({ status: 'succeeded' });
  } finally {
    await run.dispose();
  }
}));

it.each([['Session', openSession], ['Run', startRun]] as const)(
  'settles an OpenCode 1 external-directory request in the %s workspace',
  (_surface, start) => withOpenCodeEngine(async engine => {
    const conversation = await start(engine, 'Read a synthetic file outside the workspace.');
    const { vendor } = engine;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      // OpenCode 1.19.0 asks for external_directory before its read of the file.
      await vendor.replay!([{ type: 'permission.asked', properties: {
        id: 'per_external_read', sessionID: '$conversation', permission: 'external_directory',
        patterns: ['/fixture-outside/*'], always: ['/fixture-outside/*'],
        metadata: { filepath: '/fixture-outside/fixture.txt', parentDir: '/fixture-outside' },
        tool: { messageID: '$assistant', callID: 'call_outside_read' },
      } }]);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.answer('approved');
      const settled = vi.fn();
      void vendor.replay!([]).then(() => settled('once'), settled);
      await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('once'));
      await vendor.say('The requested read finished.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    } finally {
      await conversation.dispose();
    }
  }, 'managed'),
);

it.each([
  ['a command', { name: 'Bash', input: { command: 'touch notes.txt' } }, { command: 'touch notes.txt' }],
  ['a new file', { name: 'Write', input: { filePath: 'notes.txt', content: 'Buy milk' } }, { file_path: 'notes.txt', content: 'Buy milk' }],
] as const)('shows %s as one row that says what it is, whether the person is asked or a Session answer covers it', (_what, call, named) => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  /** Without the row that sums up the files a turn changed. */
  const callRows = () => {
    const { rows, agentState } = conversation.readTranscriptSources();
    const opened = createReducer();
    reducer(opened, rows, agentState, [], { mainHistoryStartLoaded: true });
    return [...opened.messages.values()].flatMap(({ tool }) => tool && tool.name !== 'Diff' ? [tool] : []);
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const asked = vendor.askForTool(call);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 });
    expect(callRows()).toMatchObject([{ input: named, state: 'running', permission: { status: 'pending' } }]);
    await conversation.answer('approved_for_session');
    expect(await asked).toBe('allowed');
    expect(await vendor.askForTool(call)).toBe('allowed');
    await vendor.say('Both calls succeeded.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    expect(callRows()).toMatchObject([
      { name: call.name, input: call.input, state: 'completed', permission: { status: 'approved' } },
      { name: call.name, input: call.input, state: 'completed', permission: { status: 'approved' } },
    ]);
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  {
    name: 'a closed single choice after a blank option',
    field: { key: 'target', type: 'string', title: 'Target', options: [
      { label: '', value: '' }, { label: '  Preview  ', value: '  Preview  ' },
    ] },
    allowCustom: false,
    customText: null,
    expected: '  Preview  ',
  },
  {
    name: 'multiple selections with custom text',
    field: { key: 'target', type: 'multiselect', title: 'Target', custom: true, options: [
      { label: 'Preview', value: 'preview-id' },
    ] },
    allowCustom: true,
    customText: 'Another target',
    expected: ['preview-id', 'Another target'],
  },
] as const)('posts the native OpenCode V2 answer for $name', ({ field, allowCustom, customText, expected }) => withOpenCodeV2Engine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const reply = vendor.askForm([field]);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 });
    const request = Object.values(conversation.pendingAsks)[0]!;
    const { questions } = buildAgentRequestSemanticSummary({
      kind: 'user_action', toolName: request.tool, toolInput: request.arguments, questionV1: request.questionV1,
    });
    expect.soft(questions).toMatchObject([{ allowCustom, choices: [{ label: 'Preview' }] }]);
    const question = questions[0]!;
    await conversation.answerQuestions({
      answers: { [question.answerKey]: [question.choices[0]!.value] },
      ...(customText === null ? {} : { answerDetails: { [question.answerKey]: { freeText: customText } } }),
    });
    expect(await reply).toEqual({ target: expected });
    await vendor.say('Form received.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
  } finally {
    await conversation.dispose();
  }
}));

it('shows a question as one row with its answer, live and after reopening', () => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  const live = createReducer();
  let read = 0;
  /** The question's rows as the open App has them, and as one that opens this Session now. */
  const questionRows = () => {
    const { rows, agentState } = conversation.readTranscriptSources();
    reducer(live, rows.slice(read), agentState);
    read = rows.length;
    const reopened = createReducer();
    reducer(reopened, rows, agentState, [], { mainHistoryStartLoaded: true });
    return [live, reopened].map(({ messages }) => [...messages.values()].flatMap(({ tool }) => tool ? [tool] : []));
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const told = vendor.askQuestions([{ header: 'Target', question: 'Where should it go?', options: [
      { label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' }] }]);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 });
    for (const tools of questionRows()) {
      expect(tools).toMatchObject([{ name: 'AskUserQuestion', state: 'running', permission: { status: 'pending' },
        input: { questions: [{ question: 'Where should it go?', options: [{ label: 'Preview' }, { label: 'Production' }] }] } }]);
    }
    await conversation.answerQuestions(['Production']);
    expect(await told).toEqual([['Production']]);
    await vendor.say('On its way');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    for (const tools of questionRows()) {
      expect(tools).toMatchObject([{ name: 'AskUserQuestion', state: 'completed', permission: { status: 'approved' } }]);
      const { id } = (tools[0]!.input as { questions: { id: string }[] }).questions[0]!;
      expect(tools[0]!.result).toMatchObject({ answers: { [id]: ['Production'] } });
    }
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  ['the connection closes without a response', 'dropNextPromptResponse'],
  ['the server responds with HTTP 500', 'failNextPromptWithServerError'],
] as const)('reports uncertain delivery and takes the next message in the same Session when %s', (_failure, simulateFailure) => withOpenCodeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await vendor.say('Ready.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);

    vendor[simulateFailure]();
    await conversation.send('An uncertain message');
    expect(await conversation.outcome()).toEqual({
      status: 'failed',
      reason: 'It is unknown whether the message arrived',
    });

    await conversation.send('The next message');
    await vi.waitFor(() => expect(vendor.prompts.at(-1)?.text).toContain('The next message'), { timeout: 5_000 });
    expect(vendor.prompts.at(-1)?.conversation).toBe(vendor.prompts[0]?.conversation);
    await vendor.say('The next message arrived.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
  } finally {
    await conversation.dispose();
  }
}));


it.each([
  { surface: 'Session', cuts: 2 },
  { surface: 'kept Run', cuts: 3 },
  { surface: 'one-time Run', cuts: 2 },
] as const)('retracts $cuts interrupted OpenCode V1 attempts in a $surface', ({ surface, cuts }) => withOpenCodeEngine(async engine => {
  const conversation = surface === 'Session'
    ? await openSession(engine, 'P7-G4-V1')
    : await startRun(engine, 'P7-G4-V1', {
      ...(surface === 'one-time Run' ? { bounded: true as const } : {}),
      attached: createRunParentSession(engine),
      exposeDrafts: true,
    });
  const rows = () => JSON.stringify(conversation.readAppTranscriptSources().rows);
  const marker = (attempt: number) => `P7-PARTIAL-V1-${attempt}`;
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    // OpenCode 1.19.0 resets its stream on retry without changing the assistant ID.
    // The stand-in's cut can leave a text snapshot in history without a step-finish.
    const part = (id: string, type: string, extra?: Record<string, unknown>) => ({
      type: 'message.part.updated', properties: { part: {
        id, type, sessionID: '$conversation', messageID: '$assistant', ...extra,
      } },
    });
    for (let attempt = 1; attempt <= cuts; attempt += 1) {
      const partID = `prt_retry_${attempt}`;
      const start = Date.now();
      await engine.vendor.replay!([
        part(`step_${attempt}`, 'step-start'),
        part(partID, 'text', { text: '', time: { start } }),
        { type: 'message.part.delta', properties: {
          sessionID: '$conversation', messageID: '$assistant', partID, field: 'text', delta: marker(attempt),
        } },
        ...(attempt === 1 ? [] : [part(partID, 'text', { text: marker(attempt), time: { start, end: start + 1 } })]),
        { type: 'session.status', properties: { sessionID: '$conversation', status: {
          type: 'retry', attempt, message: 'Connection lost while reading the response', next: start + 2,
        } } },
        { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'busy' } } },
      ]);
    }
    const start = Date.now();
    await engine.vendor.replay!([
      part('step_whole', 'step-start'),
      part('prt_whole', 'text', { text: 'P7-WHOLE-V1', time: { start, end: start + 1 } }),
      part('step_finish', 'step-finish', { reason: 'stop' }),
    ]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    if ('readRunResponse' in conversation) {
      if (surface === 'one-time Run') await conversation.waitForRunTerminal();
      expect(await conversation.readRunResponse()).toMatchObject({ latestToolResult: 'P7-WHOLE-V1' });
    }
    expect(rows()).toContain('P7-WHOLE-V1');
    expect(rows()).not.toContain('P7-PARTIAL-V1');
  } finally { await conversation.dispose(); }
}));

function v1RetryPlayback(recording: keyof typeof v1Retry.cases) {
  const capture = v1Retry.cases[recording];
  const shift = Date.now() - capture.start;
  // Move the capture's wall clock into this turn, keeping the vendor clock order.
  const adaptTimes = (frames: readonly unknown[]) => JSON.parse(JSON.stringify(frames), (_key, value: unknown) =>
    typeof value === 'number' && value >= 1798500000000 ? value + shift : value) as unknown[];
  return { frames: capture.output, idle: adaptTimes(capture.idle), adaptTimes };
}

it.each([
  { surface: 'Session', recording: '1.19.6 answer', expected: ['WHOLE'] },
  { surface: 'kept Run', recording: '1.19.0 answer', expected: ['WHOLE'] },
  { surface: 'one-time Run', recording: '1.19.6 answer', expected: ['WHOLE'] },
  { surface: 'Session', recording: '1.19.6 tool', expected: ['BEFORE_TOOL', 'WHOLE'] },
  { surface: 'Session', recording: '1.19.6 thinking', expected: ['WHOLE'] },
  { surface: 'Session', recording: '1.19.6 helper', expected: ['PARENT_BEFORE', 'WHOLE', 'PARENT_WHOLE'] },
] as const)('streams OpenCode V1 drafts and withdraws cut answers in a $surface ($recording)', ({ surface, recording, expected }) => withOpenCodeEngine(async engine => {
  const liveRunText: string[] = [];
  const conversation = surface === 'Session'
    ? await openSession(engine, 'V1CUT prompt')
    : await startRun(engine, 'V1CUT prompt', {
      ...(surface === 'one-time Run' ? { bounded: true as const, ioMode: 'streaming' as const } : {}),
      attached: createRunParentSession(engine),
      exposeDrafts: true,
      observeMessage(message) {
        if (message.type === 'model-output' && message.textDelta !== undefined) liveRunText.push(message.textDelta);
      },
    });
  type Row = ReturnType<typeof conversation.readAppTranscriptSources>['rows'][number];
  const appRows = () => conversation.readAppTranscriptSources().rows;
  const checkNoCuts = (value: unknown) => expect(JSON.stringify(value)).not.toMatch(/CUT[12]/);
  const checkRows = (rows: readonly Row[]) => {
    checkNoCuts(rows);
    const parts = rows.flatMap(row => row.role === 'agent' ? row.content : []);
    expect(parts.flatMap(part => part.type === 'text' && part.text.length > 0 ? [part.text] : [])).toEqual(expected);
    if (recording === '1.19.6 thinking') {
      expect(parts.flatMap(part => part.type === 'thinking' ? [part.thinking] : []).join('')).toMatch(/THINK1.*THINK2.*THINK3/s);
    }
    if (recording === '1.19.6 tool') expect(JSON.stringify(rows)).toContain('V1CUT_SAMPLE');
  };
  const { frames, idle, adaptTimes } = v1RetryPlayback(recording);
  const helper = recording === '1.19.6 helper';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    let offset = 0;
    for (const [index, frame] of frames.entries()) {
      if (frame.type !== 'session.status' || !('status' in frame.properties) || frame.properties.status?.type !== 'retry') continue;
      await engine.vendor.replay!(adaptTimes(frames.slice(offset, index)));
      const cut = 'CUT' + ('attempt' in frame.properties.status ? frame.properties.status.attempt : '');
      if (helper) {
        // V1 text is pending in the helper until its transcript settles.
        await vi.waitFor(() => expect(JSON.stringify(appRows())).toContain('PARENT_BEFORE'));
        checkNoCuts(appRows());
      } else if (surface === 'one-time Run') {
        await vi.waitFor(() => expect(liveRunText.join('')).toContain(cut));
      } else {
        await vi.waitFor(() => expect(JSON.stringify(appRows())).toContain(cut));
        if (recording === '1.19.6 thinking') {
          expect(JSON.stringify(appRows())).toContain(cut.replace('CUT', 'THINK'));
        }
      }
      await engine.vendor.replay!(adaptTimes([frame]));
      await vi.waitFor(() => checkNoCuts(appRows()));
      offset = index + 1;
    }
    const finalDelta = frames.findIndex((frame, index) => index >= offset
      && frame.type === 'message.part.delta' && 'delta' in frame.properties
      && frame.properties.delta === (helper ? 'PARENT_WHOLE' : 'WHOLE'));
    expect(finalDelta).toBeGreaterThan(offset);
    await engine.vendor.replay!(adaptTimes(frames.slice(offset, finalDelta + 1)));
    await vi.waitFor(() => expect(surface === 'one-time Run' ? liveRunText.join('') : JSON.stringify(appRows()))
      .toContain(helper ? 'PARENT_WHOLE' : 'WHOLE'));
    await engine.vendor.replay!(adaptTimes(frames.slice(finalDelta + 1)));
    await engine.vendor.replay!(idle);
    expect(await conversation.outcome()).toEqual(COMPLETED);
    if ('readRunResponse' in conversation) {
      if (surface === 'one-time Run') {
        await conversation.waitForRunTerminal();
        expect(liveRunText.join('')).toMatch(/CUT1.*CUT2.*WHOLE/s);
      }
      expect(await conversation.readRunResponse()).toMatchObject({ latestToolResult: 'WHOLE' });
    }
    checkRows(appRows());
    const page = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', managedEndpoint: true, directory: engine.cwd },
      dialect: 'v1',
      providerSessionId: engine.vendor.prompts[0]!.conversation,
      managedEndpointRead: engine.vendor.readHistory,
      direction: 'older',
      maxBytes: 100_000,
      maxItems: 20,
    });
    checkNoCuts(page.items);
    const historyText = page.items.flatMap(({ raw }) => {
      if (raw.role !== 'agent' || raw.content.type !== 'acp') return [];
      const data = raw.content.data;
      return data && typeof data === 'object' && 'type' in data && data.type === 'message' && 'message' in data
        ? [data.message] : [];
    });
    expect(historyText).toEqual(expected.filter(text => !helper || text !== 'WHOLE'));
    const reopened = await conversation.reopen(null);
    try {
      checkRows(reopened.readAppTranscriptSources().rows);
    } finally { await reopened.dispose(); }
  } finally { await conversation.dispose(); }
}));

it('keeps the OpenCode V1 answer the person saw before stopping an unfinished step', () => withOpenCodeEngine(async engine => {
  const conversation = await openSession(engine, 'V1CUT prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const { frames, adaptTimes } = v1RetryPlayback('1.19.6 answer');
    const beforeRetry = frames.findIndex(frame => frame.type === 'session.status'
      && 'status' in frame.properties && frame.properties.status?.type === 'retry');
    await engine.vendor.replay!(adaptTimes(frames.slice(0, beforeRetry)));
    await vi.waitFor(() => expect(JSON.stringify(conversation.readAppTranscriptSources().rows)).toContain('CUT1'));
    await conversation.stop();
    expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
    expect(JSON.stringify(conversation.readAppTranscriptSources().rows)).toContain('CUT1');
    const reopened = await conversation.reopen(null);
    try {
      expect(JSON.stringify(reopened.readAppTranscriptSources().rows)).toContain('CUT1');
    } finally { await reopened.dispose(); }
  } finally { await conversation.dispose(); }
}));

it.each(['Session', 'kept Run', 'one-time Run'] as const)('retracts only the OpenCode V2 messages named by the retry frames in a %s', surface => withOpenCodeV2Engine(async engine => {
  const conversation = surface === 'Session'
    ? await openSession(engine, 'First prompt')
    : await startRun(engine, 'First prompt', {
      ...(surface === 'one-time Run' ? { bounded: true as const } : {}),
      attached: createRunParentSession(engine),
      exposeDrafts: true,
    });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    // OpenCode 2.6.7, G/out-mine/oc2-half-once.wire.jsonl, lines 57-86.
    const error = {
      type: 'provider.transport',
      message: 'Connection lost while reading the response: ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()',
      status: 200,
    };
    await engine.vendor.say('Earlier retained answer.', { input: 1000, output: 20 });
    await engine.vendor.say('half 1 of an answer', { input: 1000, output: 20 });
    engine.vendor.retryV2Answer(error, 2);
    await engine.vendor.say('half 2 of an answer');
    engine.vendor.retryV2Answer(error, 3);
    await engine.vendor.say('All of the answer.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    if ('readRunResponse' in conversation) {
      if (surface === 'one-time Run') await conversation.waitForRunTerminal();
      expect(await conversation.readRunResponse()).toMatchObject({
        run: { status: surface === 'one-time Run' ? 'succeeded' : 'running' },
        latestToolResult: 'Earlier retained answer.\n\nAll of the answer.',
      });
    }
    const rows = JSON.stringify(conversation.readAppTranscriptSources().rows);
    expect(rows).toContain('Earlier retained answer.');
    expect(rows).toContain('All of the answer.');
    expect(rows).not.toContain('half 1 of an answer');
    expect(rows).not.toContain('half 2 of an answer');
  } finally { await conversation.dispose(); }
}));

// OpenCode 2.6.7, F/out-F4/oc2-stop-late-helper.wire.jsonl.
async function acknowledgeBackgroundHelper(vendor: OpenCodeVendor, id: string, sessionID: string) {
  const call = { sessionID: '$conversation', assistantMessageID: '$assistant', id };
  await vendor.replay!([
    { type: 'session.tool.input.started', data: { ...call, name: 'subagent' } },
    { type: 'session.tool.called', data: { ...call,
      input: { description: 'Look it up', prompt: 'Check the fixtures', agent: 'general', background: true }, executed: false } },
    { type: 'session.tool.success', data: { ...call, content: [{ type: 'text', text: 'The subagent is working in the background.' }],
      metadata: { sessionID, status: 'running', truncated: false } } },
  ]);
}

it.each(['Session', 'attached kept Run'] as const)('reports OpenCode V2 helpers after the answer and uses the existing Session row Stop (%s)', surface => withOpenCodeV2Engine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const observed = withRuntimeObserver(engine, event => { events.push(event); });
  const conversation = surface === 'Session' ? await openSession(observed, 'Ask a helper')
    : await startRun(observed, 'Ask a helper', { attached: createRunParentSession(observed) });
  const { vendor } = engine;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    // Deliver the parent acknowledgement before receiving any child stream events.
    const helper = vendor.openV2ChildModelRequest('ses_helper', undefined, true, { discovery: 'inventory' });
    const unrelated = vendor.openV2ChildModelRequest('ses_unrelated', 'ses_unrelated_parent');
    const sibling = vendor.openV2ChildModelRequest('ses_sibling', undefined, true, { interruption: 'unconfirmed' });
    const refused = vendor.openV2ChildModelRequest('ses_refused', undefined, true, { interruption: 'refused' });
    const shell = 'stopNativeSubagent' in conversation ? vendor.launchBackgroundShell('echo SHELL_DONE') : undefined;
    await acknowledgeBackgroundHelper(vendor, 'toolu_helper', 'ses_helper');
    await acknowledgeBackgroundHelper(vendor, 'toolu_sibling', 'ses_sibling');
    await acknowledgeBackgroundHelper(vendor, 'toolu_refused', 'ses_refused');
    await vendor.say('The helper is still working.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    expect(conversation.working).toBe(false);
    expect(helper.signal.aborted).toBe(false);
    const readHelper = (id: string) => {
      const { rows, agentState } = conversation.readAppTranscriptSources();
      const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
      return deriveSubAgentSidechainSubagents({ messages }).find(agent => agent.transcript?.sidechainId === id);
    };
    if ('stopNativeSubagent' in conversation) {
      await vi.waitFor(() => {
        for (const id of ['ses_helper', 'ses_sibling', 'ses_refused']) {
          expect(readHelper(id)).toMatchObject({ status: 'running', capabilities: { canStop: true } });
        }
        expect(events.findLast(event => event.kind === 'runtime-activity-snapshot')).toMatchObject({ state: 'active', activeCount: 3 });
      });
      const toolId = readHelper('ses_helper')?.transcript?.nativeControlToolId;
      const siblingToolId = readHelper('ses_sibling')?.transcript?.nativeControlToolId;
      if (!toolId || !siblingToolId) throw new Error('A running helper row did not carry its control identity');
      expect(await conversation.stopNativeSubagent(toolId)).toEqual({ status: 'requested' });
      await vi.waitFor(() => expect(readHelper('ses_helper')).toMatchObject({
        status: 'cancelled', capabilities: { canStop: false },
      }));
      expect(helper.signal.aborted).toBe(true);
      expect(await conversation.stopNativeSubagent(toolId)).toEqual({ status: 'not_running' });
      expect(sibling.receivedInterrupt()).toBe(false);
      expect(unrelated.receivedInterrupt()).toBe(false);
      const refusedToolId = readHelper('ses_refused')?.transcript?.nativeControlToolId;
      if (!refusedToolId) throw new Error('The helper that refuses Stop did not carry its control identity');
      const unconfirmed = await conversation.stopNativeSubagent(siblingToolId);
      const refusedStop = await conversation.stopNativeSubagent(refusedToolId);
      expect([unconfirmed, refusedStop]).toEqual([{ status: 'unavailable' }, { status: 'unavailable' }]);
      expect(sibling.receivedInterrupt()).toBe(true);
      expect(refused.receivedInterrupt()).toBe(true);
      expect(sibling.signal.aborted).toBe(false);
      expect(refused.signal.aborted).toBe(false);
      for (const id of ['ses_sibling', 'ses_refused']) {
        expect(readHelper(id)).toMatchObject({ status: 'running', capabilities: { canStop: true } });
      }
      expect(events.findLast(event => event.kind === 'runtime-activity-snapshot')).toMatchObject({ state: 'active', activeCount: 2 });
    } else {
      const run = conversation.readRun();
      expect(run).toMatchObject({ turnInFlight: false });
      if (!run) throw new Error('The kept Run was missing');
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(run.runId))?.state.nativeRuntimeActivity).toBe('active'));
      expect(helper.receivedInterrupt()).toBe(false);
    }
    if (shell) await vi.waitFor(async () => expect(await readBackgroundShellCards(conversation, shell)).toMatchObject([
      { result: { metadata: { status: 'running' } } },
    ]));
    await conversation.send('Message after the first answer');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(vendor.prompts[1]?.conversation).toBe(vendor.prompts[0]?.conversation);
    sibling.finish('succeeded');
    refused.finish('failed');
    if ('readRun' in conversation) helper.finish('succeeded');
    await vendor.say('Answer after the helper launch');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    expect(conversation.shown()).toContain('Answer after the helper launch');
    if ('readRun' in conversation) {
      const run = conversation.readRun();
      if (!run) throw new Error('The kept Run was missing');
      await vi.waitFor(async () => {
        const retained = await readRetainedExecutionRunRecord(run.runId);
        expect(retained?.state.status).toBe('running');
        expect(retained?.state.nativeRuntimeActivity).toBeUndefined();
      });
    } else {
      await vi.waitFor(() => expect(events.findLast(event => event.kind === 'runtime-activity-snapshot'))
        .toMatchObject({ state: 'idle', activeCount: 0 }));
    }
  } finally { await conversation.dispose(); }
}));

it('clears retained OpenCode V2 helper activity when the person stops the kept Run', () => withOpenCodeV2Engine(async engine => {
  const run = await startRun(engine, 'Ask a helper', { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const helper = engine.vendor.openV2ChildModelRequest('ses_helper');
    await acknowledgeBackgroundHelper(engine.vendor, 'toolu_helper', 'ses_helper');
    await engine.vendor.say('The helper is still working.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toEqual(COMPLETED);
    expect(helper.signal.aborted).toBe(false);
    const runId = run.readRun()?.runId;
    if (!runId) throw new Error('The kept Run was missing');
    const readRetained = () => readRetainedExecutionRunRecord(runId);
    await vi.waitFor(async () => expect((await readRetained())?.state.nativeRuntimeActivity).toBe('active'));
    expect(await run.stopAppRun()).toMatchObject({ ok: true, status: 'cancelled' });
    await run.waitForRunTerminal();
    await vi.waitFor(async () => {
      const retained = await readRetained();
      expect(retained?.state.status).toBe('cancelled');
      expect(retained?.state.nativeRuntimeActivity).toBeUndefined();
    });
  } finally { await run.dispose(); }
}));

it.each(['missed terminal event', 'process exit', 'Session Stop', 'native child removed while disconnected'] as const)('reports OpenCode V2 helpers idle after %s', ending =>
  withOpenCodeEngine(async engine => {
    const events: AgentSessionRuntimeEvent[] = [];
    const hostEvents: AgentSessionRuntimeEvent[] = [];
    let activityOnRewatch: AgentSessionRuntimeEvent | undefined;
    const observed = withRuntimeObserver(engine, (event, watch) => {
      events.push(event);
      if (ending !== 'native child removed while disconnected'
        || event.kind !== 'runtime-activity-snapshot' || event.state !== 'unknown') return;
      watch(next => {
        if (next.kind === 'runtime-activity-snapshot') activityOnRewatch = next;
      }).dispose();
    });
    const session = await openSession({ ...observed, onHostRuntimeEvent: event => { hostEvents.push(event); } }, 'Ask a helper');
    const activity = () => events.findLast(event => event.kind === 'runtime-activity-snapshot');
    const hostActivity = () => hostEvents.findLast(event => event.kind === 'runtime-activity-snapshot');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const helper = engine.vendor.openV2ChildModelRequest('ses_helper');
      await acknowledgeBackgroundHelper(engine.vendor, 'toolu_helper', 'ses_helper');
      await vi.waitFor(() => expect(activity()).toMatchObject({ state: 'active', activeCount: 1 }));
      await vi.waitFor(() => expect(hostActivity()).toMatchObject({ state: 'active', activeCount: 1 }));
      // A failing parent execution does not end a separately running child.
      engine.vendor.failV2Execution({ type: 'provider.transport', message: 'Connection lost while reading the response', status: 200 });
      expect(await session.outcome()).toMatchObject({ status: 'failed' });
      expect(helper.signal.aborted).toBe(false);
      expect(activity()).toMatchObject({ state: 'active', activeCount: 1 });
      if (ending === 'native child removed while disconnected') helper.finish('failed', 'after-removal');
      else if (ending === 'missed terminal event') helper.finish('failed', 'after-disconnect');
      else if (ending === 'process exit') await helper.exitProcess('process first');
      else expect(await session.stopSession()).toEqual({ status: 'requested' });
      await vi.waitFor(() => expect(activity()).toMatchObject({ state: 'idle', activeCount: 0 }));
      await vi.waitFor(() => expect(hostActivity()).toMatchObject({ state: 'idle', activeCount: 0 }));
      if (ending === 'process exit') {
        await vi.waitFor(() => expect(hostEvents.findIndex(event => event.kind === 'runtime-ended'))
          .toBeGreaterThan(hostEvents.indexOf(hostActivity()!)));
      }
      if (ending === 'native child removed while disconnected') {
        expect(activityOnRewatch).toMatchObject({ state: 'unknown', activeCount: 0 });
      }
    } finally { await session.dispose(); }
  }, 'managed-v2', { executable: 'opencode2', shape: 'release' }));

it.each(['Session', 'kept Run', 'attached kept Run'] as const)('stops OpenCode V2 helpers in a %s and accepts the next message', surface => withOpenCodeV2Engine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const observed = withRuntimeObserver(engine, event => { events.push(event); });
  const conversation = surface === 'Session' ? await openSession(observed, 'First message')
    : await startRun(observed, 'First message', surface === 'attached kept Run' ? { attached: createRunParentSession(observed) } : {});
  const { vendor } = engine;
  const heldCancellationReports = vendor.holdV2CancellationReportRequests();
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    // OpenCode 2.6.7 reports the child Session separately from the parent's subagent tool.
    const child = vendor.openV2ChildModelRequest('ses_child');
    const nested = vendor.openV2ChildModelRequest('ses_nested', 'ses_child');
    const unrelated = vendor.openV2ChildModelRequest('ses_other', 'ses_other_parent');
    const launch = async (target: { sessionID: string; assistantMessageID: string; id: string }, childSessionId: string) => {
      await vendor.replay!([
        { type: 'session.tool.input.started', data: { ...target, name: 'subagent' } },
        { type: 'session.tool.called', data: { ...target, input: { description: 'Look it up', prompt: 'Check the fixtures', agent: 'general' }, executed: false } },
        { type: 'session.tool.success', data: { ...target, content: [{ type: 'text', text: 'The subagent is working in the background.' }],
          metadata: { sessionID: childSessionId, status: 'running', truncated: false } } },
      ]);
    };
    await launch({ sessionID: 'ses_child', assistantMessageID: 'helper-reply', id: 'toolu_nested' }, 'ses_nested');
    await launch({ sessionID: '$conversation', assistantMessageID: '$assistant', id: 'toolu_helper' }, 'ses_child');
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result',
      toolCallId: 'toolu_helper',
      output: expect.objectContaining({ status: 'async_launched', metadata: expect.objectContaining({ sessionID: 'ses_child' }) }),
    })));
    await vendor.say('The helper is still working.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    expect(child.signal.aborted).toBe(false);

    await conversation.send('Message to stop');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    const refused = vendor.openV2ChildModelRequest('ses_refused', undefined, false);
    await launch({ sessionID: '$conversation', assistantMessageID: '$assistant', id: 'toolu_refused' }, 'ses_refused');
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result', toolCallId: 'toolu_refused', output: expect.objectContaining({ status: 'async_launched' }),
    })));
    await conversation.stop();
    expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
    await vi.waitFor(() => {
      expect(refused.receivedInterrupt()).toBe(true);
      expect(refused.signal.aborted).toBe(false);
      expect(child.signal.aborted).toBe(true);
      expect(nested.signal.aborted).toBe(true);
      expect(unrelated.receivedInterrupt()).toBe(false);
      expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === 'toolu_refused'))
        .toEqual([expect.objectContaining({ output: expect.objectContaining({ status: 'async_launched' }) })]);
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'tool-result', toolCallId: 'toolu_helper', output: expect.objectContaining({ status: 'aborted' }),
      }));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'tool-result', toolCallId: 'toolu_nested', output: expect.objectContaining({ status: 'aborted' }),
        sidechainId: 'ses_child',
      }));
    });
    await vi.waitFor(() => expect(conversation.working).toBe(false));
    if ('stopNativeSubagent' in conversation) {
      await vi.waitFor(() => expect(events.findLast(event => event.kind === 'runtime-activity-snapshot'))
        .toMatchObject({ state: 'active', activeCount: 1 }));
    }
    if (surface !== 'kept Run') await vi.waitFor(() => {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const parentCards = sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
      const readCard = (cards: typeof parentCards, toolCallId: string, scope?: string) => {
        const id = scope ? namespaceSidechainCallId({ sidechainId: scope, toolCallId }) : toolCallId;
        const card = cards.find(row => row.kind === 'tool-call' && row.tool.id === id);
        if (card?.kind !== 'tool-call') throw new Error(`Missing helper card ${id}`);
        return card.tool;
      };
      const helper = readCard(parentCards, 'toolu_helper', sidechainId);
      const childSidechainId = resolveToolTranscriptSidechainId({ tool: helper, normalizedToolName: helper.name });
      expect(childSidechainId).toBe('ses_child');
      if (surface === 'Session') {
        const nested = readCard(projectSidechainMessages(state, childSidechainId!), 'toolu_nested');
        expect(resolveToolTranscriptSidechainId({ tool: nested, normalizedToolName: nested.name })).toBe('ses_nested');
        expect(resolveToolStatusIndicatorKind(nested)).toBe('stopped');
      }
      expect(resolveToolStatusIndicatorKind(helper)).toBe('stopped');
      expect(resolveToolStatusIndicatorKind(readCard(parentCards, 'toolu_refused', sidechainId))).toBe('running');
    });
    refused.finish('succeeded');
    if ('stopNativeSubagent' in conversation) await vi.waitFor(() => expect(events.findLast(event => event.kind === 'runtime-activity-snapshot'))
      .toMatchObject({ state: 'idle', activeCount: 0 }));
    await conversation.send('Message after Stop');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
    expect(vendor.prompts[2]?.conversation).toBe(vendor.prompts[0]?.conversation);
    await vendor.say('Answer after Stop');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toEqual(COMPLETED);
    expect(conversation.shown()).toContain('Answer after Stop');
    expect([...heldCancellationReports]).toEqual([]);
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  ['OpenCode 1', withOpenCodeEngine],
  ['OpenCode 2', withOpenCodeV2Engine],
] as const)('shows the introduction above the helper card in %s', (dialect, run) => run(async ({ vendor, ...engine }) => {
  const conversation = await openSession({ ...engine, vendor }, 'Ask a helper.');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const text = 'I ask a helper.';
    await vendor.say(text);
    const input = { description: 'Look it up', prompt: 'CHILDTASK say the word' };
    const data = { sessionID: '$conversation', assistantMessageID: '$assistant', id: 'toolu_helper' };
    // oc1-order-helper.wire.jsonl:136–162 and oc2-order-helper.wire.jsonl:77–89.
    await vendor.replay!(dialect === 'OpenCode 1' ? [
      { type: 'message.part.updated', properties: { part: {
        id: 'prt_intro', type: 'text', text, sessionID: '$conversation', messageID: '$assistant',
        time: { start: Date.now(), end: Date.now() },
      } } },
      { type: 'message.part.updated', properties: { part: {
        id: 'prt_helper', type: 'tool', tool: 'task', callID: 'toolu_helper', sessionID: '$conversation', messageID: '$assistant',
        state: { status: 'running', input: { ...input, subagent_type: 'general' }, metadata: { sessionId: 'ses_helper' } },
      } } },
    ] : [
      { type: 'session.text.ended', data: { sessionID: '$conversation', assistantMessageID: '$assistant', ordinal: 0, text } },
      { type: 'session.tool.input.started', data: { ...data, name: 'subagent' } },
      { type: 'session.tool.called', data: { ...data, input: { ...input, agent: 'general' }, executed: false } },
      { type: 'session.tool.progress', data: { ...data, metadata: { sessionID: 'ses_helper', status: 'running' } } },
    ]);
    await vi.waitFor(() => {
      const shown = conversation.shown();
      expect(shown).toContain(text);
      expect(shown).toContain('SubAgent');
      expect(shown.indexOf(text)).toBeLessThan(shown.indexOf('SubAgent'));
    });
  } finally {
    await conversation.dispose();
  }
}));

describe.each([
  ['OpenCode 1', withOpenCodeEngine, 'task', { subagent_type: 'general' }],
  ['OpenCode 2', withOpenCodeV2Engine, 'subagent', { agent: 'general' }],
] as const)('%s helper approval', (_dialect, run, toolName, agentInput) => {
  it.each([
    ['Session', 'approved'],
    ['Session', 'denied'],
    ['Run', 'approved'],
    ['Run', 'denied'],
  ] as const)('keeps the introduction before the helper in a %s when %s', (surface, decision) => run(async engine => {
    const { vendor } = engine;
    const prompt = 'Ask a helper.';
    const conversation = surface === 'Session'
      ? await openSession(engine, prompt)
      : await startRun(engine, prompt, { attached: createRunParentSession(engine), exposeDrafts: true });
    const text = 'I ask a helper.';
    const live = createReducer();
    const seen = new Map<string, string>();
    const emptyTranscript = (): OrderedTranscript => ({ messageIdsOldestFirst: [], messagesById: {} });
    let liveTranscript = emptyTranscript();
    const readVisible = (reopened = false) => {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const state = reopened ? createReducer() : live;
      const changed = reopened ? rows.filter(row => row.seq !== undefined)
        : rows.filter(row => seen.get(row.id) !== JSON.stringify(row));
      if (!reopened) for (const row of changed) seen.set(row.id, JSON.stringify(row));
      // Shared Session readers receive transcript rows without the owner's AgentState.
      const update = reducer(state, changed, surface === 'Session' ? null : agentState, [], { mainHistoryStartLoaded: true });
      const transcript = applyReducedMessages(reopened ? emptyTranscript() : liveTranscript, update.messages, update.removedRootMessageIds);
      if (!reopened) liveTranscript = transcript;
      const messages = sidechainId ? projectSidechainMessages(state, sidechainId)
        : transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]!);
      return messages.flatMap(message => message.kind === 'agent-text' && message.text === text ? [text]
        : message.kind === 'tool-call' && (message.tool.name === toolName || message.tool.name === 'SubAgent')
          ? [message.tool.permission?.status ?? 'helper'] : []);
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      // The recorded order: text, the native helper call, then its permission.
      // No child session id exists yet for a call waiting to run.
      await vendor.say(text);
      if (toolName === 'task') {
        await vendor.replay!([{ type: 'message.part.updated', properties: { part: {
          id: '$textPart', type: 'text', text, sessionID: '$conversation', messageID: '$assistant',
          time: { start: Date.now(), end: Date.now() },
        } } }]);
      } else {
        await vendor.replay!([{ type: 'session.text.ended', data: {
          sessionID: '$conversation', assistantMessageID: '$assistant', ordinal: 0, text,
        } }]);
      }
      await vi.waitFor(() => expect(readVisible()).toEqual([text]));
      const asked = vendor.askForTool({ name: toolName, input: { description: 'Look it up', prompt: 'Find the answer', ...agentInput } });
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await vi.waitFor(() => expect(readVisible()).toEqual([text, 'pending']), { timeout: 3_000 });
      await conversation.answer(decision);
      expect(await asked).toBe(decision === 'approved' ? 'allowed' : 'refused');
      await vi.waitFor(() => expect(readVisible()).toEqual([text, decision]));
      await vendor.say(decision === 'approved' ? 'The helper finished.' : 'I continued without the helper.');
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      await vi.waitFor(() => {
        expect(readVisible()).toEqual([text, decision]);
        expect(readVisible(true)).toEqual([text, decision]);
      });
    } finally {
      await conversation.dispose();
    }
  }));
});

describe.each([
  { name: 'OpenCode 1.19.6', run: withOpenCodeEngine, capture: helperApproval.oc1, callId: 'toolu_66t9315r9s',
    parentReply: /The child was asked/ },
  { name: 'OpenCode 2.6.7', run: withOpenCodeV2Engine, capture: helperApproval.oc2, callId: 'toolu_kzogulscph',
    parentReply: /The child was asked/ },
])('$name recorded helper approval', ({ run, capture, callId, parentReply }) => {
  it('keeps the approved helper at its call between the introduction and the parent replies on reload', () => run(async engine => {
    const conversation = await openSession(engine, capture.input);
    const persisted = () => conversation.readAppTranscriptSources().rows.filter(row => row.seq !== undefined);
    const read = (rows: ReturnType<typeof persisted>, state = createReducer(), base?: OrderedTranscript) => {
      const update = reducer(state, rows, null, [], { mainHistoryStartLoaded: true });
      const transcript = applyReducedMessages(base ?? { messageIdsOldestFirst: [], messagesById: {} }, update.messages, update.removedRootMessageIds);
      const root = transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]!);
      const helper = root.filter(row => row.kind === 'tool-call').find(row => row.tool.id === callId);
      const sidechainId = helper && resolveToolTranscriptSidechainId({ tool: helper.tool, normalizedToolName: helper.tool.name });
      const helperText = sidechainId
        ? projectSidechainMessages(state, sidechainId).flatMap(row => row.kind === 'agent-text' ? [row.text] : [])
        : [];
      return { transcript, root, helper, helperText };
    };
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!(capture.steps[0]!.frames);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      const [requestId] = Object.keys(conversation.pendingAsks);
      expect(requestId).toBeDefined();
      const findRecordedCall = (rows: ReturnType<typeof persisted>) => rows.find(row => row.role === 'agent'
        && row.content.some(part => part.type === 'tool-call' && part.id === callId && !part.permission));
      const offeredRows = await vi.waitFor(() => {
        const rows = persisted();
        expect(read(rows).helper?.tool.permission?.status).toBe('pending');
        expect(findRecordedCall(rows), 'the pending permission already has a committed native call').toBeDefined();
        return rows;
      });
      const liveState = createReducer();
      const offered = read(offeredRows, liveState);
      const callSequence = findRecordedCall(offeredRows)!.seq;
      expect(offered.helper?.seq).toBe(callSequence);
      await conversation.answer('approved');
      await engine.vendor.replay!(capture.steps[1]!.frames);
      await vi.waitFor(() => {
        expect(read(persisted()).root.some(row => row.kind === 'agent-text' && parentReply.test(row.text))).toBe(true);
        expect(read(persisted()).helperText.join(' ')).toContain('WALNUT');
      });

      const rows = persisted();
      const toolRows = rows.flatMap(row => row.role === 'agent'
        ? row.content.flatMap(part => part.type === 'tool-call' ? [{ ...part, seq: row.seq }] : [])
        : []);
      const offers = toolRows.filter(part => part.id === requestId && part.permission);
      expect(offers.map(part => [part.permission?.status, part.permission?.toolCallId ?? part.id])).toEqual([
        ['pending', callId], ['approved', callId],
      ]);
      const calls = toolRows.filter(part => part.id === callId && !part.permission);
      expect(calls).toMatchObject([{ seq: callSequence, input: { sidechainId: expect.any(String) } }]);
      const fresh = read(rows);
      const before = fresh.root.find(row => row.kind === 'agent-text' && /I ask a child/.test(row.text));
      const after = fresh.root.filter(row => row.kind === 'agent-text' && parentReply.test(row.text));
      expect(before).toBeDefined();
      expect(fresh.root.filter(row => row.kind === 'tool-call' && row.tool.id === callId)).toHaveLength(1);
      expect(fresh.helper?.tool.state).toBe('completed');
      expect.soft(fresh.helper?.seq).toBe(callSequence);
      const seen = new Map(offeredRows.map(row => [row.id, JSON.stringify(row)]));
      const live = read(rows.filter(row => seen.get(row.id) !== JSON.stringify(row)), liveState, offered.transcript);
      expect.soft(live.helper?.seq).toBe(callSequence);
      expect.soft(live.helper?.tool.state).toBe('completed');
      expect.soft(fresh.root.indexOf(fresh.helper!)).toBeGreaterThan(fresh.root.indexOf(before!));
      for (const reply of after) expect.soft(fresh.root.indexOf(fresh.helper!)).toBeLessThan(fresh.root.indexOf(reply));
      expect(fresh.root.some(row => row.kind === 'agent-text' && row.text.includes('The child says WALNUT.'))).toBe(false);
    } finally {
      await conversation.dispose();
    }
  }));
});

it('refuses an undiscovered helper relaunched directly in OpenCode', () => withOpenCodeV2Engine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const session = await openSession(withRuntimeObserver({ ...engine, nativePendingPresentOwner: true }, event => { events.push(event); }), null);
  const childSessionId = 'ses_hidden_helper';
  try {
    await session.send('Start a helper');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const child = engine.vendor.openV2ChildModelRequest(childSessionId, undefined, true, { discovery: 'held' });
    child.publishLaunch('toolu_hidden_helper_start');
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result', toolCallId: 'toolu_hidden_helper_start',
      output: expect.objectContaining({ status: 'async_launched' }),
    })));
    await engine.vendor.say('The helper has started.');
    await engine.vendor.startNativePromptAfterTurn('Resume the same helper directly in OpenCode',
      async () => expect(await session.outcome()).toEqual(COMPLETED));
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    child.publishLaunch('toolu_hidden_helper_resume');
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'tool-result', toolCallId: 'toolu_hidden_helper_resume',
      output: expect.objectContaining({ status: 'async_launched' }),
    })));

    child.announceCreation();
    const marker = join(engine.cwd, 'hidden-helper-write.txt');
    const permission = child.askForShell({ command: 'echo made > hidden-helper-write.txt', description: 'Write a file' },
      () => writeFile(marker, 'made\n'));
    expect(await Promise.race([
      permission,
      vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
    ])).toBe('reject');
    expect(session.asked).toBe(0);
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await session.dispose(); }
}));

describe.each(['Session', 'Run'] as const)('OpenCode V2 late helper permissions in a %s', surface => {
  it.each(['approved', 'denied', 'read-only', 'cancelled'] as const)('settles a late helper write as %s', async decision => {
    await withOpenCodeV2Engine(async engine => {
      const events: AgentSessionRuntimeEvent[] = [];
      const observed = withRuntimeObserver(engine, event => { events.push(event); });
      const conversation = surface === 'Session'
        ? await openSession(observed, 'Start the helper', undefined, undefined, undefined, decision === 'read-only' ? 'read-only' : 'default')
        : await startRun(observed, 'Start the helper', {
          attached: createRunParentSession(observed),
          permissionMode: decision === 'read-only' ? 'read_only' : 'default',
        });
      const { vendor } = engine;
      const marker = join(engine.cwd, 'made.txt');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        const childSessionId = 'ses_late_helper';
        // The helper may still send events even when OpenCode refuses its interrupt.
        const positive = decision === 'approved' || decision === 'denied';
        const discovery = surface === 'Session' && (positive || decision === 'cancelled') ? 'held' :
          surface === 'Run' && decision === 'approved' ? 'inventory' : undefined;
        const child = vendor.openV2ChildModelRequest(childSessionId, undefined, decision !== 'cancelled', { discovery });
        // OpenCode 2.6.7 reports the child and its parent separately from the launch tool result.
        const launchCallId = 'toolu_late_helper';
        child.publishLaunch(launchCallId);
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'tool-result', toolCallId: launchCallId,
          output: expect.objectContaining({ status: 'async_launched', metadata: expect.objectContaining({ sessionID: childSessionId }) }),
        })));
        if (decision === 'cancelled') {
          await conversation.stop();
          expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
          expect(child.signal.aborted).toBe(false);
        } else {
          await vendor.say('The helper is still working.');
          await vendor.finishTurn();
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        }

        if (discovery === 'held') {
          // The earlier inventory refresh missed this child. One route sees creation,
          // while the other discovers the same child from inventory on the early ask.
          if (decision === 'approved') child.announceCreation();
          else child.revealInInventory();
        }
        let replied = false;
        const permission = child.askForShell({ command: 'echo made > made.txt', description: 'Write a file' },
          () => writeFile(marker, 'made\n'));
        void permission.then(() => { replied = true; }, () => { replied = true; });
        if (positive) {
          await vi.waitFor(() => expect(replied || conversation.openAsks > 0).toBe(true));
          expect(conversation.openAsks).toBe(1);
          await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          await conversation.answer(decision);
          expect(conversation.asked).toBe(1);
        } else {
          await vi.waitFor(() => expect(replied).toBe(true));
          expect(conversation.asked).toBe(0);
        }

        expect(await permission).toBe(decision === 'approved' ? 'once' : 'reject');
        if (decision === 'approved') await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
        else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await conversation.dispose();
      }
    });
  });
});

/** The latest launch of a helper decides who answers for it, whoever sends the next message. */
it.each([
  // Another permission restarts OpenCode, so what the helper asks afterwards comes from the restarted program.
  { name: 'keeps its limit after a freer turn', turns: ['read-only', 'yolo'], launches: [0], asks: false },
  { name: 'asks after a later turn launched it again', turns: ['default', 'default'], launches: [0, 1], asks: true },
  { name: 'belongs to the turn of the helper that started it', turns: ['default'], launches: [0], asks: true, nested: true },
  { name: 'keeps the limit of the helper that started it', turns: ['read-only'], launches: [0], asks: false, nested: true },
  // Nobody saw who started the other helper, so its launch replaces the proven one.
  { name: 'loses its turn when another helper launches it again', turns: ['default'], launches: [0], asks: false, relaunched: true },
] as const)('an OpenCode V2 helper $name', testCase => withOpenCodeV2Engine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const session = await openSession(withRuntimeObserver(engine, event => { events.push(event); }), null);
  const { vendor } = engine;
  const childSessionId = 'ses_owned_helper';
  const nestedSessionId = 'ses_owned_nested';
  const otherSessionId = 'ses_owned_other';
  const launched = async (callId: string) => vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
    kind: 'tool-result', toolCallId: callId, output: expect.objectContaining({ status: 'async_launched' }),
  })));
  let asking: ReturnType<typeof vendor.openV2ChildModelRequest> | undefined;
  try {
    for (const [index, permission] of testCase.turns.entries()) {
      await session.send(`Message ${index}`, permission);
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index + 1));
      const child = asking = vendor.openV2ChildModelRequest(childSessionId);
      if ((testCase.launches as readonly number[]).includes(index)) {
        child.publishLaunch(`toolu_owned_${index}`);
        await launched(`toolu_owned_${index}`);
      }
      if ('nested' in testCase || 'relaunched' in testCase) {
        const [launcher, target] = 'nested' in testCase ? [childSessionId, nestedSessionId] : [otherSessionId, childSessionId];
        if ('nested' in testCase) asking = vendor.openV2ChildModelRequest(nestedSessionId, childSessionId);
        else vendor.openV2ChildModelRequest(otherSessionId);
        const nestedCall = { sessionID: launcher, assistantMessageID: 'helper-reply', id: 'toolu_nested' };
        await vendor.replay!([
          { type: 'session.tool.input.started', data: { ...nestedCall, name: 'subagent' } },
          { type: 'session.tool.called', data: { ...nestedCall, input: { description: 'Look', prompt: 'Look', agent: 'general' }, executed: false } },
          { type: 'session.tool.success', data: { ...nestedCall, content: [{ type: 'text', text: 'The subagent is working in the background.' }],
            metadata: { sessionID: target, status: 'running', truncated: false } } },
        ]);
        await launched('toolu_nested');
      }
      if (index < testCase.turns.length - 1) {
        await vendor.replay!([{ type: 'session.execution.succeeded', data: { sessionID: childSessionId } }]);
      }
      await vendor.say(`Answer ${index}`);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    }
    const marker = join(engine.cwd, 'owned-helper.txt');
    const permission = asking!.askForShell({ command: 'echo made > owned-helper.txt', description: 'Write a file' },
      () => writeFile(marker, 'made\n'));
    const first = await Promise.race([permission, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    expect(first).toBe(testCase.asks ? 'asked' : 'reject');
    if (testCase.asks) {
      await session.answer('approved');
      expect(await permission).toBe('once');
      await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
    } else {
      expect(session.asked).toBe(0);
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally { await session.dispose(); }
}));
