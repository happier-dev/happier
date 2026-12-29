import { projectSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  captureConsoleJsonOutput,
  captureConsoleText,
  captureStderr,
  captureStdout,
} from '@/testkit/logger/captureOutput';

const {
  execute,
  createCliActionExecutor,
  createCliActionExecutorFromCredentials,
  readStoredCredentials,
  fetchSessionById,
  fetchAccountEncryptionCurrentness,
  ensureCliActionPolicySettings,
  executorFactoryCredentials,
} = vi.hoisted(() => {
  const execute = vi.fn();
  const executorFactoryCredentials: unknown[] = [];
  return {
    execute,
    createCliActionExecutor: vi.fn((params: Readonly<{ credentials: unknown }>) => {
      executorFactoryCredentials.push(params.credentials);
      return { execute };
    }),
    createCliActionExecutorFromCredentials: vi.fn((params: Readonly<{ credentials: unknown }>) => {
      executorFactoryCredentials.push(params.credentials);
      return {
        execute,
        resolveSessionTarget: async () => ({ ok: true as const, sessionId: 'c012345678901234567890123' }),
      };
    }),
    readStoredCredentials: vi.fn(),
    fetchSessionById: vi.fn(),
    fetchAccountEncryptionCurrentness: vi.fn(),
    ensureCliActionPolicySettings: vi.fn(),
    executorFactoryCredentials,
  };
});

vi.mock('@/session/actions/createCliActionExecutor', () => ({
  createCliActionExecutor,
}));

vi.mock('@/session/actions/createCliActionExecutorFromCredentials', () => ({
  createCliActionExecutorFromCredentials,
}));

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readStoredCredentials,
  };
});

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionById,
}));

vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
  fetchAccountEncryptionCurrentness,
}));

vi.mock('@/session/actions/ensureCliActionPolicySettings', () => ({
  ensureCliActionPolicySettings,
}));

vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: {
      ...actual.configuration,
      activeServerId: 'server-1',
    },
  };
});

import { FIRST_CLASS_SESSION_COMMANDS } from './firstClassSessionCommands';
import { handleSessionCliCommand } from './commands/session';
// Settle the workflow's source graph during collection so the parity case measures dispatch.
import './commands/session/create';

const sessionId = 'c012345678901234567890123';
const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};

type ParityCase = Readonly<{
  command: 'spawn' | 'list' | 'send' | 'history' | 'stop' | 'delegate';
  nestedPath: readonly string[];
  args: readonly string[];
}>;

type Invocation = Readonly<{
  stdout: string;
  stderr: string;
  exitCode: number;
  actionCalls: readonly unknown[][];
  factoryCredentials: readonly unknown[];
  readStoredCredentialsCalls: number;
}>;

function normalizeActionCallsForParity(actionCalls: readonly unknown[][]): unknown[][] {
  return actionCalls.map((call) => call.map((value, index) => {
    if (index !== 2 || !value || typeof value !== 'object') return value;
    const context = value as Record<string, unknown>;
    // Each equivalent invocation owns fresh transport/retry identities. Their
    // values are deliberately not part of the projected command contract.
    return {
      ...context,
      ...('actionRequestId' in context ? { actionRequestId: '<action-request-id>' } : {}),
      ...('signal' in context ? { signal: '<abort-signal>' } : {}),
    };
  }));
}

function actionResult(actionId: string): unknown {
  switch (actionId) {
    case 'session.spawn_new':
      return {
        ok: true,
        result: projectSessionSpawnNewActionResultV1({
          type: 'success',
          sessionId,
          disposition: 'created',
          executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
          organizationPlacement: { folderId: null, tagIds: [] },
          initialInput: { status: 'notRequested' },
        }),
      };
    case 'session.list':
      return { ok: true, result: { sessions: [], nextCursor: null, hasNext: false } };
    case 'session.message.send':
      return { ok: true, result: { ok: true, sessionId, localId: 'local-1', waited: false } };
    case 'session.transcript.get':
      return {
        ok: true,
        result: {
          ok: true,
          sessionId,
          items: [],
          nextCursor: null,
          hasMore: false,
          diagnostics: { rawRowsScanned: 0, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 },
        },
      };
    case 'session.wait.idle':
      return { ok: true, result: { ok: true, sessionId, idle: true, observedAt: 123 } };
    case 'session.stop':
      return { ok: true, result: { ok: true, sessionId, stopped: true } };
    case 'action.options.resolve':
      return {
        ok: true,
        result: {
          actionId: 'subagents.delegate.start',
          fieldPath: 'backendTargetKeys',
          optionsSourceId: 'execution.backends.enabled',
          options: [{ value: 'agent:com.acme.agent/acme', label: 'Acme Agent' }],
        },
      };
    case 'subagents.delegate.start':
      return { ok: true, result: { results: [{ key: 'agent:com.acme.agent/acme' }] } };
    default:
      throw new Error(`Unexpected action: ${actionId}`);
  }
}

function resetInvocationSpies(): void {
  execute.mockClear();
  createCliActionExecutor.mockClear();
  createCliActionExecutorFromCredentials.mockClear();
  readStoredCredentials.mockClear();
  executorFactoryCredentials.length = 0;
}

async function captureInvocation(invoke: () => Promise<void>): Promise<Invocation> {
  const stdout = captureStdout();
  const stderr = captureStderr();
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await invoke();
    return {
      stdout: stdout.text(),
      stderr: stderr.text(),
      exitCode: process.exitCode ?? 0,
      actionCalls: execute.mock.calls.map((call) => [...call]),
      factoryCredentials: [...executorFactoryCredentials],
      readStoredCredentialsCalls: readStoredCredentials.mock.calls.length,
    };
  } finally {
    process.exitCode = previousExitCode;
    stderr.restore();
    stdout.restore();
  }
}

async function runNested(parityCase: ParityCase): Promise<Invocation> {
  resetInvocationSpies();
  return await captureInvocation(async () => {
    await handleSessionCliCommand({
      args: ['session', ...parityCase.nestedPath, ...parityCase.args],
      rawArgv: ['happier', 'session', ...parityCase.nestedPath, ...parityCase.args],
      terminalRuntime: null,
    });
  });
}

async function runFirstClass(parityCase: ParityCase): Promise<Invocation> {
  const command = FIRST_CLASS_SESSION_COMMANDS.find((entry) => entry.command === parityCase.command);
  if (!command) throw new Error(`Missing first-class command: ${parityCase.command}`);

  resetInvocationSpies();
  return await captureInvocation(async () => {
    await command.handler({
      args: [parityCase.command, ...parityCase.args],
      rawArgv: ['happier', parityCase.command, ...parityCase.args],
      terminalRuntime: null,
    });
  });
}

describe('first-class session command parity', () => {
  beforeEach(async () => {
    execute.mockReset();
    execute.mockImplementation(async (actionId: string) => actionResult(actionId));
    createCliActionExecutor.mockClear();
    createCliActionExecutorFromCredentials.mockClear();
    readStoredCredentials.mockReset();
    readStoredCredentials.mockResolvedValue(credentials);
    await updateMachineRegistration(() => ({ machineId: 'machine-1' }));
    fetchSessionById.mockReset();
    fetchSessionById.mockResolvedValue({ id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null });
    fetchAccountEncryptionCurrentness.mockReset();
    fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain' });
    ensureCliActionPolicySettings.mockReset();
    ensureCliActionPolicySettings.mockResolvedValue(undefined);
  });

  it.each<ParityCase>([
    {
      command: 'spawn',
      nestedPath: ['create'],
      args: ['--path', '/tmp/project', '--machine-id', 'machine-1', '--agent', 'agent:happier.agent.claude/claude', '--spawn-attempt-id', 'spawn-1', '--json'],
    },
    { command: 'list', nestedPath: ['list'], args: ['--json'] },
    { command: 'send', nestedPath: ['send'], args: [sessionId, 'Hello', '--local-id', 'local-1', '--json'] },
    { command: 'history', nestedPath: ['history'], args: [sessionId, '--json'] },
    { command: 'stop', nestedPath: ['stop'], args: [sessionId, '--json'] },
    {
      command: 'delegate',
      nestedPath: ['delegate', 'start'],
      args: [sessionId, 'Delegate this.', '--agent', 'Acme Agent', '--json'],
    },
  ])('$command projects to the same canonical action contract', async (parityCase) => {
    const nested = await runNested(parityCase);
    const firstClass = await runFirstClass(parityCase);

    expect(normalizeActionCallsForParity(nested.actionCalls), JSON.stringify({ nested, firstClass })).toEqual(normalizeActionCallsForParity(firstClass.actionCalls));
    expect(nested.stdout).toBe(firstClass.stdout);
    expect(nested.stderr).toBe(firstClass.stderr);
    expect(nested.exitCode).toBe(firstClass.exitCode);
    expect(nested.exitCode, nested.stdout).toBe(0);
    expect(nested.factoryCredentials).toHaveLength(1);
    expect(firstClass.factoryCredentials).toHaveLength(1);
    expect(nested.factoryCredentials[0]).toBe(credentials);
    expect(firstClass.factoryCredentials[0]).toBe(credentials);
    expect(nested.readStoredCredentialsCalls).toBe(1);
    expect(firstClass.readStoredCredentialsCalls).toBe(1);
  });

  it('sends to the exact Run through root, nested and compatibility commands', async () => {
    const target = {
      command: 'send',
      nestedPath: ['send'],
      args: [sessionId, 'Hello', '--run', 'run-9', '--local-id', 'local-1', '--json'],
    } satisfies ParityCase;
    const root = await runFirstClass(target);
    const nested = await runNested(target);
    const compatibility = await runNested({
      ...target,
      nestedPath: ['run', 'send'],
      args: [sessionId, 'run-9', 'Hello', '--local-id', 'local-1', '--json'],
    });

    for (const invocation of [root, nested, compatibility]) {
      expect(invocation.exitCode, invocation.stdout).toBe(0);
      expect(invocation.actionCalls.map(([action, input]) => [action, input])).toEqual([
        ['session.message.send', expect.objectContaining({
          sessionId, message: 'Hello', localId: 'local-1', recipient: { kind: 'execution_run', runId: 'run-9' },
        })],
      ]);
    }
    expect(normalizeActionCallsForParity(nested.actionCalls)).toEqual(normalizeActionCallsForParity(root.actionCalls));
    expect(normalizeActionCallsForParity(compatibility.actionCalls)).toEqual(normalizeActionCallsForParity(root.actionCalls));
    expect(nested.stdout).toBe(root.stdout);
  });

  it('reports the offending option with canonical usage through nested and first-class commands', async () => {
    const parityCase: ParityCase = {
      command: 'list',
      nestedPath: ['list'],
      args: ['--definitely-invalid'],
    };
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = undefined;
      const nestedOutput = captureConsoleText();
      let nestedText: string;
      try {
        await handleSessionCliCommand({
          args: ['session', ...parityCase.nestedPath, ...parityCase.args],
          rawArgv: ['happier', 'session', ...parityCase.nestedPath, ...parityCase.args],
          terminalRuntime: null,
        });
        nestedText = nestedOutput.text();
      } finally {
        nestedOutput.restore();
      }
      const nestedExitCode = process.exitCode;

      const command = FIRST_CLASS_SESSION_COMMANDS.find((entry) => entry.command === parityCase.command);
      expect(command).toBeDefined();
      process.exitCode = undefined;
      const firstClassOutput = captureConsoleText();
      let firstClassText: string;
      try {
        await command!.handler({
          args: [parityCase.command, ...parityCase.args],
          rawArgv: ['happier', parityCase.command, ...parityCase.args],
          terminalRuntime: null,
        });
        firstClassText = firstClassOutput.text();
      } finally {
        firstClassOutput.restore();
      }
      const firstClassExitCode = process.exitCode;

      expect(nestedText).toContain('happier session list [options]');
      expect(firstClassText).toContain('happier list [options]');
      expect(nestedText).toContain('Unknown option: --definitely-invalid');
      expect(firstClassText).toContain('Unknown option: --definitely-invalid');
      expect(nestedExitCode).toBe(1);
      expect(firstClassExitCode).toBe(1);
      expect(readStoredCredentials).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it('keeps invalid_arguments stable while preserving the offending option in JSON', async () => {
    const command = FIRST_CLASS_SESSION_COMMANDS.find((entry) => entry.command === 'list');
    expect(command).toBeDefined();
    const previousExitCode = process.exitCode;
    process.exitCode = undefined;
    const output = captureConsoleJsonOutput();
    try {
      await command!.handler({
        args: ['list', '--definitely-invalid', '--json'],
        rawArgv: ['happier', 'list', '--definitely-invalid', '--json'],
        terminalRuntime: null,
      });

      expect(output.json()).toMatchObject({
        ok: false,
        kind: 'session_list',
        error: {
          code: 'invalid_arguments',
          message: expect.stringContaining('Unknown option: --definitely-invalid'),
        },
      });
      expect(process.exitCode).toBe(1);
      expect(readStoredCredentials).not.toHaveBeenCalled();
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  });
});
