import { expect, it, vi } from 'vitest';
import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { createContextFixture, managedServiceHandle, unsetAccountSettings } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../../../../packages/plugins/opencode/src/agent/systemTool';
import { withTempDir } from '@/testkit/fs/tempDir';
import { startRun } from './host';
import { fillRecording } from './recordings/fill';
import recording from './recordings/opencode-v2-multi-step.json';

type Frame = (typeof recording)[number];
const model = { providerID: 'fixture', id: 'model', variant: 'default' };
const baseUrl = 'http://127.0.0.1:4097';
const sessionID = 'ses_recorded';

const json = (body: unknown, status = 200) => ({
  ok: status < 400, status, statusText: '', headers: { 'content-type': 'application/json' },
  body: status === 204 ? null : new Response(JSON.stringify(body)).body,
});

function recordedVendor(cwd: string) {
  const { exec, logger, storage } = createContextFixture({ managedServerBaseUrl: baseUrl });
  const session = { id: sessionID, location: { directory: cwd }, time: { created: 1, updated: 1 }, agent: 'build', model };
  const prompts: { id: string; text: string }[] = [];
  const requests: string[] = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let messages: readonly object[] = [];
  const encode = (frame: Frame) => new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`);
  const emit = (frame: Frame) => {
    for (const stream of streams) stream.enqueue(encode(frame));
  };
  const request = async ({ pathAndQuery, method = 'GET', body, signal }: ManagedServiceRequest) => {
    const { pathname: path } = new URL(pathAndQuery, baseUrl);
    requests.push(`${method} ${path}`);
    const list = (data: unknown[]) => json({ data, cursor: {} });
    if (path === '/api/info') return json({ version: '2.6.7', pid: 1, urls: [baseUrl], paths: {} });
    if (path === '/api/event') return { ...json(null), headers: { 'content-type': 'text/event-stream' },
      body: new ReadableStream<Uint8Array>({ start(controller) {
        streams.add(controller);
        signal?.addEventListener('abort', () => streams.delete(controller), { once: true });
        controller.enqueue(encode(recording[0]!));
      } }) };
    if (path === '/api/plugin') return list([{ id: 'opencode' }]);
    if (path === '/api/agent') return list([{ id: 'build', name: 'Build', mode: 'primary', hidden: false }]);
    if (path === '/api/provider') return list([{ id: model.providerID, name: 'Fixture' }]);
    if (path === '/api/model') return list([{ ...model, modelID: model.id, name: 'Model', enabled: true, status: 'active',
      capabilities: { tools: true, input: ['text'], output: ['text'] } }]);
    if (path === '/api/model/default') return json({ data: model });
    if (path === '/api/session') return method === 'POST' ? json({ data: session }) : list([session]);
    if (path === '/api/session/active') return json({ data: {} });
    if (path === `/api/session/${sessionID}`) return json({ data: session });
    if (path === `/api/session/${sessionID}/message`) return list([...messages]);
    if (path === `/api/session/${sessionID}/prompt`) {
      const { id = 'msg_recorded_prompt', text }: { id?: string; text: string } =
        JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
      prompts.push({ id, text });
      messages = [{ id, type: 'user', text, time: { created: 1 } }];
      return json({ data: { id, sessionID, type: 'user', payload: { text }, delivery: 'steer', time: { created: 1 } } });
    }
    if (method !== 'GET') return json(null, 204);
    return list([]);
  };

  return {
    prompts, requests,
    services: {
      exec: {
        systemTools: { ...exec.systemTools, async resolve(input: Parameters<typeof exec.systemTools.resolve>[0]) {
          return { ...await exec.systemTools.resolve(input), executable: { kind: 'systemTool' as const, id: OPEN_CODE_SYSTEM_TOOL_ID } };
        } },
        async run() {
          return {
            termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
            stdout: new TextEncoder().encode('2.6.7\n'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
          };
        },
      },
      logger, storage, settings: unsetAccountSettings,
      connectedAccounts: { getBinding: async () => null, watch(_purpose: string, listener: (event: { kind: 'resync'; authorityChanged: false }) => void) {
        listener({ kind: 'resync', authorityChanged: false });
        return { dispose() {} };
      } },
      managedServices: { supervise: async () => managedServiceHandle({ baseUrl, request }) },
    },
    play({ allSteps, tools }: { allSteps: boolean; tools: boolean }) {
      const prompt = prompts[0]!;
      const frames = fillRecording(recording, { sessionID, inboxID: prompt.id, prompt: prompt.text }) as readonly Frame[];
      const stepStarts = frames.filter(event => event.type === 'session.step.started');
      const skipped = allSteps ? undefined : stepStarts[1]!.data.assistantMessageID;
      const selected = frames.slice(1, -1).filter(event => (skipped === undefined || event.data.assistantMessageID !== skipped)
        && (tools || !event.type.startsWith('session.tool.')));
      selected.forEach(emit);
      return () => {
        // The inventory is populated from the same vendor steps, after streaming has finished.
        const assistant = stepStarts.filter(step => step.data.assistantMessageID !== skipped).map(({ data }) => {
          const id = data.assistantMessageID;
          const events = selected.filter(event => event.data.assistantMessageID === id);
          const ended = events.find(event => event.type === 'session.step.ended')!.data;
          const text = events.find(event => event.type === 'session.text.ended')!.data.text;
          return { id, type: 'assistant', agent: data.agent, model, content: [{ type: 'text', text }],
            time: { created: data.started, completed: (data.started ?? 1) + 1 },
            finish: ended.finish, tokens: ended.tokens, cost: ended.cost };
        });
        messages = [...messages, ...assistant, { id: 'msg_idle', type: 'idle', outcome: 'succeeded',
          time: { created: (assistant.at(-1)?.time.completed ?? 1) + 1 } }];
        emit(frames.at(-1)!);
      };
    },
  };
}

it.each([
  { name: 'two assistant messages', allSteps: false, tools: false, answer: 'Opening.\n\nFinished.' },
  { name: 'text around a tool call', allSteps: false, tools: true, answer: 'Opening.\n\nFinished.' },
  { name: 'a late history snapshot after three messages', allSteps: true, tools: true, answer: 'Opening.\n\nContinuing.\n\nFinished.' },
].flatMap(scenario => ([false, true] as const).map(bounded => ({
  ...scenario, bounded, surface: bounded ? 'one-task Run' : 'kept Run',
}))))('keeps $name in order once in a $surface', ({ bounded, answer, ...scenario }) => withTempDir('happier-engine-opencode-history-', async cwd => {
  const vendor = recordedVendor(cwd);
  const runtime = await createOpenCodeAgentRuntime({
    plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal: new AbortController().signal,
  });
  const deltas: string[] = [];
  const tools: string[] = [];
  const run = await startRun({
    agentId: 'opencode', cwd, runtime, services: vendor.services, model: 'fixture/model', effort: null, effortOption: 'reasoning_effort',
    vendor: {
      prompts: [], steers: [], stops: 0, running: 0,
      say: async () => { throw new Error('Use the recorded frames'); },
      finishTurn: async () => { throw new Error('Use the recorded frames'); },
      askForTool: async () => { throw new Error('Use the recorded frames'); },
      hitUsageLimit: async () => { throw new Error('Use the recorded frames'); },
      refuseStart: () => { throw new Error('Use the recorded frames'); },
      loseNextAnswer: () => { throw new Error('Use the recorded frames'); },
    },
  }, 'Read the sample', {
    ...(bounded ? { bounded: true } : {}),
    observeMessage: message => {
      if (message.type === 'model-output' && message.textDelta !== undefined) deltas.push(message.textDelta);
      if (message.type === 'tool-call') tools.push(message.callId);
    },
  });
  try {
    await vi.waitFor(() => {
      expect(run.readRun()?.error, vendor.requests.join('\n')).toBeUndefined();
      expect(vendor.prompts).toHaveLength(1);
    });
    const finish = vendor.play(scenario);
    await vi.waitFor(() => {
      expect(deltas.join('')).toBe(answer.replaceAll('\n', ''));
      expect(tools).toHaveLength(scenario.tools ? scenario.allSteps ? 2 : 1 : 0);
    });
    finish();
    expect(await run.outcome()).toEqual({ status: 'completed', reason: '' });
    if (bounded) await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({ latestToolResult: answer });
  } finally {
    await run.dispose();
  }
}));
