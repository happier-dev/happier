import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readFileEventually, writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { AcpBackend, buildInitializeRequest, type AcpPermissionHandler } from '../AcpBackend';
import { createConfiguredAcpBackend } from '../catalog/configured/createConfiguredAcpBackend';
import { createConfiguredAcpRuntime } from '../catalog/configured/createConfiguredAcpRuntime';
import type { ResolvedConfiguredAcpBackend } from '../catalog/configured/resolveConfiguredAcpBackendFromAccountSettings';
import { createCatalogDefinedAcpBackend, type CatalogDefinedAcpBackendOptions } from '../catalog/createCatalogDefinedAcpBackend';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { requireCatalogEntry } from '@/backends/catalog';
import { createMessageBufferFixture, createSessionProviderInputConsumerFixture } from '@/testkit/backends/catalogAcpRuntime';
import { FakePermissionSession } from '@/testkit/backends/permissionHandler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCatalogProviderAcpRuntime } from '../runtime/createCatalogProviderAcpRuntime';

type Decision = Awaited<ReturnType<AcpPermissionHandler['handleToolCall']>> & {
  answers?: Readonly<Record<string, readonly string[]>>;
};

// Recorded from `agy acp` 1.5.18 (`ask_question` tool) with `clientCapabilities.elicitation.form`.
const AGY_ELICITATION = {
  mode: 'form',
  message: 'The agent has a question.',
  toolCallId: 'call_1',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: 'Which color do you prefer?',
        oneOf: [
          { const: '1', title: '(Recommended) Red' },
          { const: '2', title: 'Green' },
          { const: '3', title: 'Blue' },
        ],
      },
      q1_other: {
        type: 'string',
        title: 'Other',
        description: 'Optional free-form answer to: Which color do you prefer?',
      },
    },
  },
};

// Kimi Code 2.9.0 emits these two messages for one AskUserQuestion tool call.
const KIMI_QUESTIONS = [
  {
    question: 'Which work should we prioritize?',
    header: 'Scope',
    options: [
      { label: 'Tests', description: 'Run the regression suite.' },
      { label: 'Docs', description: 'Update usage examples.' },
    ],
  },
  {
    question: 'Choose all affected clients.\nWhich clients are in scope?',
    header: 'Scope',
    multi_select: true,
    options: [
      { label: 'CLI', description: 'Terminal client.' },
      { label: 'Web', description: 'Browser client.' },
      { label: 'Mobile', description: 'Mobile app.' },
    ],
  },
] as const;

const KIMI_ELICITATION = {
  mode: 'form',
  message: 'Which work should we prioritize?\nChoose all affected clients.\nWhich clients are in scope?',
  toolCallId: '0:call_1',
  requestedSchema: {
    type: 'object',
    properties: {
      q0: {
        type: 'string',
        title: 'Scope',
        oneOf: [
          { const: 'Tests', title: 'Tests', description: 'Run the regression suite.' },
          { const: 'Docs', title: 'Docs', description: 'Update usage examples.' },
        ],
      },
      q1: {
        type: 'array',
        title: 'Scope',
        minItems: 1,
        items: { anyOf: [
          { const: 'CLI', title: 'CLI', description: 'Terminal client.' },
          { const: 'Web', title: 'Web', description: 'Browser client.' },
          { const: 'Mobile', title: 'Mobile', description: 'Mobile app.' },
        ] },
      },
    },
    required: ['q0', 'q1'],
  },
};

function writeElicitingAgent(
  dir: string,
  resultFile: string,
  elicitation: typeof AGY_ELICITATION | typeof KIMI_ELICITATION = AGY_ELICITATION,
  toolCallInput?: unknown,
): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'eliciting-agent.cjs',
    source: `
      const fs = require('node:fs');
      let buf = '';
      let initCapabilities = null;
      let promptId = null;
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      const elicit = ${JSON.stringify(elicitation)};
      const rawInput = ${JSON.stringify(toolCallInput ?? null)};
      process.stdin.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split('\\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.id === 'elicit-1' && !msg.method) {
            fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ initCapabilities, response: msg }));
            send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
            continue;
          }
          if (msg.method === 'initialize') {
            initCapabilities = msg.params.clientCapabilities;
            fs.writeFileSync(${JSON.stringify(`${resultFile}.initialize`)}, JSON.stringify(initCapabilities));
            send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
          } else if (msg.method === 'session/new') {
            send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'test-session' } });
          } else if (msg.method === 'session/prompt') {
            promptId = msg.id;
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'test-session', update: {
              sessionUpdate: 'tool_call', toolCallId: elicit.toolCallId, title: 'Run ask_question', kind: 'other', status: 'pending',
            } } });
            if (rawInput) {
              send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'test-session', update: {
                sessionUpdate: 'tool_call_update', toolCallId: elicit.toolCallId, title: 'Asking user questions', kind: 'other', status: 'in_progress', rawInput,
              } } });
            }
            send({ jsonrpc: '2.0', id: 'elicit-1', method: 'elicitation/create', params: {
              sessionId: 'test-session', ...elicit,
            } });
          } else if (msg.id !== undefined && msg.method) {
            send({ jsonrpc: '2.0', id: msg.id, result: {} });
          }
        }
      });
    `,
  });
}

function configuredElicitingAgent(dir: string, resultFile: string): ResolvedConfiguredAcpBackend {
  return {
    backendId: 'review-bot', name: 'review-bot', title: 'Review Bot',
    command: process.execPath, args: [writeElicitingAgent(dir, resultFile)],
    env: {}, transportProfile: 'generic',
    capabilities: {
      supportsLoadSession: false,
      supportsModes: 'unknown', supportsModels: 'unknown',
      supportsConfigOptions: 'unknown', promptImageSupport: 'unknown',
    },
  };
}

describe('AcpBackend form elicitation', () => {
  it('advertises form elicitation only when enabled', () => {
    const base = { clientName: 'test', clientVersion: '1.0.0' };
    expect(buildInitializeRequest(base).clientCapabilities).not.toHaveProperty('elicitation');
    expect(buildInitializeRequest({ ...base, formElicitation: true }).clientCapabilities)
      .toMatchObject({ elicitation: { form: {} } });
  });

  it('asks the session question owner and answers the agent with schema values', async () => {
    await withTempDir('happier-acp-elicitation-', async (dir) => {
      const resultFile = `${dir}/result.json`;
      const calls: Array<{ id: string; toolName: string; input: unknown }> = [];
      // agy refuses a steer while its question is open, so steering waits for the answer.
      const steerableWhileQuestionOpen: boolean[] = [];
      let backend: AcpBackend | null = null;
      const permissionHandler: AcpPermissionHandler = {
        async handleToolCall(id, toolName, input): Promise<Decision> {
          calls.push({ id, toolName, input });
          steerableWhileQuestionOpen.push(backend?.isInFlightSteerWindowOpen() ?? true);
          return { decision: 'approved', answers: { q1: ['Green'] } };
        },
      };
      backend = new AcpBackend({
        agentName: 'test',
        cwd: dir,
        command: process.execPath,
        args: [writeElicitingAgent(dir, resultFile)],
        permissionHandler,
        formElicitation: true,
      });
      try {
        const { sessionId } = await backend.startSession();
        await backend.sendPrompt(sessionId, 'ask me');
        const result = JSON.parse(await readFileEventually(resultFile, { timeoutMs: 5_000 }));
        expect(steerableWhileQuestionOpen).toEqual([false]);
        expect(result.initCapabilities).toMatchObject({ elicitation: { form: {} } });
        expect(result.response.result).toEqual({ action: 'accept', content: { q1: '2' } });
        expect(calls).toEqual([{
          id: 'call_1',
          toolName: 'AskUserQuestion',
          input: {
            questions: [expect.objectContaining({
              id: 'q1',
              question: 'Which color do you prefer?',
              multiSelect: false,
              options: [
                expect.objectContaining({ label: '(Recommended) Red' }),
                expect.objectContaining({ label: 'Green' }),
                expect.objectContaining({ label: 'Blue' }),
              ],
              freeform: expect.objectContaining({ placeholder: 'Other' }),
            })],
          },
        }]);
      } finally {
        await backend.dispose();
      }
    });
  });

  it('lets Kimi users answer every original question even when field titles repeat', async () => {
    await withTempDir('happier-acp-elicitation-', async (dir) => {
      const resultFile = join(dir, 'result.json');
      const session = new FakePermissionSession();
      const permissionHandler = new ProviderEnforcedPermissionHandler(session.asApiSessionClient(), { logPrefix: '[kimi-fixture]' });
      const backend = createCatalogDefinedAcpBackend('kimi', {
        cwd: dir,
        permissionHandler,
        launch: {
          command: process.execPath,
          args: [writeElicitingAgent(dir, resultFile, KIMI_ELICITATION, { questions: KIMI_QUESTIONS })],
        },
      });
      const toolCallId = KIMI_ELICITATION.toolCallId;
      try {
        const { sessionId } = await backend.startSession();
        await backend.sendPrompt(sessionId, 'ask me');
        await expect.poll(() => session.snapshot().requests?.[toolCallId], { timeout: 5_000 }).toMatchObject({
          tool: 'AskUserQuestion',
          arguments: {
            questions: KIMI_QUESTIONS.map((question, index) => ({
              id: `q${index}`,
              header: question.header,
              question: question.question,
              multiSelect: 'multi_select' in question,
              options: question.options,
            })),
          },
        });
        await session.rpcHandlerManager.dispatchPermission({
          id: toolCallId,
          approved: true,
          structuredAnswersV1: { q0: ['Tests'], q1: ['CLI', 'Web'] },
        });
        const result = JSON.parse(await readFileEventually(resultFile, { timeoutMs: 5_000 }));
        expect(result.initCapabilities).toMatchObject({ elicitation: { form: {} } });
        expect(result.response.result).toEqual({ action: 'accept', content: { q0: 'Tests', q1: ['CLI', 'Web'] } });
      } finally {
        await backend.dispose();
        permissionHandler.reset();
      }
    });
  });

  it.each(['configured', 'catalog'] as const)('returns form answers from an interactive Custom ACP session (%s)', async (launchKind) => {
    await withTempDir('happier-configured-acp-elicitation-', async (dir) => {
      const resultFile = join(dir, 'result.json');
      const permissionSession = new FakePermissionSession();
      const permissionHandler = new ProviderEnforcedPermissionHandler(permissionSession.asApiSessionClient(), {
        logPrefix: '[custom-acp-fixture]',
      });
      const backend = configuredElicitingAgent(dir, resultFile);
      const session = createMutableApiSessionClientFixture();
      const common = {
        loggerLabel: 'CustomAcpTest',
        directory: dir,
        session,
        messageBuffer: createMessageBufferFixture(),
        mcpServers: {},
        permissionHandler,
        onThinkingChange: () => {},
        providerInputConsumer: createSessionProviderInputConsumerFixture(),
      };
      const resolveCatalogOptions = await requireCatalogEntry('customAcp').getAcpRuntimeBackendOptionsResolver?.();
      const runtime = launchKind === 'configured'
        ? createConfiguredAcpRuntime({ ...common, backend, launchEnv: {} })
        : createCatalogProviderAcpRuntime<CatalogDefinedAcpBackendOptions>({
            ...common,
            provider: 'customAcp',
            sessionIdentity: { kind: 'runtime-only', reason: 'vendor-resume-unsupported' },
            backendOptions: {
              ...resolveCatalogOptions?.({ session }),
              launch: { command: backend.command, args: backend.args },
            },
          });
      const toolCallId = AGY_ELICITATION.toolCallId;
      try {
        await runtime.startOrLoad({});
        expect(JSON.parse(await readFileEventually(`${resultFile}.initialize`, { timeoutMs: 5_000 })))
          .toMatchObject({ elicitation: { form: {} } });
        const prompt = runtime.sendPrompt('ask me');
        void prompt.catch(() => undefined);
        await expect.poll(() => permissionSession.snapshot().requests?.[toolCallId], { timeout: 5_000 })
          .toMatchObject({
            tool: 'AskUserQuestion',
            arguments: { questions: [expect.objectContaining({ id: 'q1', options: expect.arrayContaining([
              expect.objectContaining({ label: 'Green' }),
            ]) })] },
          });
        await permissionSession.rpcHandlerManager.dispatchPermission({
          id: toolCallId, approved: true, structuredAnswersV1: { q1: ['Green'] },
        });
        const result = JSON.parse(await readFileEventually(resultFile, { timeoutMs: 5_000 }));
        expect(result.response.result).toEqual({ action: 'accept', content: { q1: '2' } });
        await prompt;
      } finally {
        await runtime.reset();
        permissionHandler.reset();
      }
    });
  });

  it('omits form support for a configured background backend with a permission handler', async () => {
    await withTempDir('happier-configured-acp-headless-', async (dir) => {
      const resultFile = join(dir, 'result.json');
      const backend = createConfiguredAcpBackend({
        cwd: dir,
        backend: configuredElicitingAgent(dir, resultFile),
        launchEnv: {},
        permissionHandler: { async handleToolCall() { return { decision: 'denied' }; } },
      });
      try {
        await backend.startSession();
        expect(JSON.parse(await readFileEventually(`${resultFile}.initialize`, { timeoutMs: 5_000 })))
          .not.toHaveProperty('elicitation');
      } finally {
        await backend.dispose();
      }
    });
  });
});
