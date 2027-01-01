import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import {
  codeModeStdioServer,
  createCodeModePermissionFixture,
  openCodeModeMcpFixture,
} from '@/mcp/runtime/codeModeMcp.testkit';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { connectSessionToolScript } from '@/cli/commands/toolsSessionMcp';
import type { ScriptToolConnection } from './runCodeModeBroker';
import { extractCodeModeToolReferences } from './extractCodeModeToolReferences';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { resolveWorkflowCodeResultContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { WorkflowDefinitionV1Schema, type WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { runWorkflowCodeStep } from './runWorkflowCodeStep';

function parseCodeDefinition(code: string, output?: WorkflowResultContract) {
  return WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: {},
    blocks: [{ kind: 'code', id: 'check', code, input: [], output }],
  });
}

const noToolsConnection: ScriptToolConnection = {
  execute: async () => ({ ok: true, result: null }),
  close: () => undefined,
};

describe('runWorkflowCodeStep', () => {
  it.each<{
    name: string;
    schema: PluginJsonSchemaV2;
    value: Parameters<typeof validateExecutionRunProfileResult>[0];
    path: string;
  }>([
    { name: 'a string root', schema: { type: 'string' }, value: 'ready', path: '' },
    { name: 'an array root', schema: { type: 'array', items: { type: 'integer' } }, value: [1], path: '' },
    { name: 'a string constant root', schema: { const: 'ready' }, value: 'ready', path: '' },
    {
      name: 'the previously rejected explicit reserved type',
      schema: { type: 'object', properties: { outcome: { type: 'boolean' } } },
      value: { outcome: true }, path: '/properties/outcome',
    },
    {
      name: 'a required Boolean outcome enumeration',
      schema: { type: 'object', required: ['outcome'], properties: { outcome: { enum: [true, false] } } },
      value: { outcome: true }, path: '/properties/outcome',
    },
    {
      name: 'an outcome required outside the allOf member that limits its type',
      schema: { type: 'object', required: ['outcome'], allOf: [{ properties: { outcome: { type: 'boolean' } } }] },
      value: { outcome: true }, path: '/properties/outcome',
    },
    {
      name: 'a required numeric summary constant',
      schema: { type: 'object', required: ['summary'], properties: { summary: { const: 1 } } },
      value: { summary: 1 }, path: '/properties/summary',
    },
    {
      name: 'a required summary with only numeric or Boolean alternatives',
      schema: { type: 'object', required: ['summary'], properties: { summary: { anyOf: [{ type: 'number' }, { type: 'boolean' }] } } },
      value: { summary: false }, path: '/properties/summary',
    },
  ])('refuses $name at workflow validation', async ({ schema, value, path }) => {
    const code = `return ${JSON.stringify(value)};`;
    const output = { kind: 'json', schema } as const;
    expect(validateExecutionRunProfileResult(value, output).ok).toBe(true);
    await expect(runWorkflowCodeStep({ code, placement: 'machine', connection: noToolsConnection }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_code_step_output' });
    expect(validateWorkflowDefinition(parseCodeDefinition(code, output)).issues).toContainEqual(expect.objectContaining({
      code: 'invalid_result_contract', path: `/blocks/0/output/schema${path}`,
    }));
  });

  it.each<{
    name: string;
    output?: WorkflowResultContract;
    value: Record<string, string | number | boolean | null>;
  }>([
    {
      name: 'an optional Boolean outcome in allOf with no outcome supplied',
      output: { kind: 'json', schema: { type: 'object', allOf: [{ properties: { outcome: { type: 'boolean' } } }] } },
      value: { ready: true },
    },
    { name: 'omitted output', value: { ready: true } },
    { name: 'legacy Text output', output: { kind: 'text' }, value: { ready: true } },
    { name: 'Decision output', output: { kind: 'decision', decisions: ['continue', 'stop'] }, value: { decision: 'continue' } },
    {
      name: 'an object alternative and a mixed enum with a viable decision',
      output: { kind: 'json', schema: { anyOf: [
        { type: 'string' },
        {
          type: 'object',
          required: ['decision', 'fingerprint', 'summary'],
          properties: {
            decision: { enum: [true, 'continue'] },
            outcome: { enum: [true, false] },
            fingerprint: { type: 'integer' },
            summary: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          },
        },
      ] } },
      value: { decision: 'continue', fingerprint: 1, summary: null, ready: true },
    },
  ])('accepts $name through the Code worker and declared result contract', async ({ output, value }) => {
    const code = `return ${JSON.stringify(value)};`;
    const definition = parseCodeDefinition(code, output);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const block = definition.blocks[0];
    if (block?.kind !== 'code') throw new Error('Expected parsed Code step');
    const result = await runWorkflowCodeStep({ code: block.code, placement: 'machine', connection: noToolsConnection });
    expect(result).toMatchObject({ ok: true, output: value });
    if (!result.ok) throw new Error(result.error);
    expect(validateExecutionRunProfileResult(StrictJsonValueSchema.parse(result.output), resolveWorkflowCodeResultContract(block).effective))
      .toEqual({ ok: true, value });
  });

  it('can finish with a duration longer than the platform timer limit', async () => {
    const result = await runWorkflowCodeStep({
      code: 'return { complete: true };',
      placement: 'machine',
      connection: { execute: async () => ({ ok: true, result: null }), close: () => undefined },
      timeoutMs: 25 * 24 * 60 * 60 * 1000,
    });
    expect(result).toMatchObject({ ok: true, output: { complete: true } });
  });

  it.runIf(process.platform === 'linux')(
    'transforms upstream JSON and invokes happier.* + mcp.* through the canonical broker and approval handler',
    async () => {
      vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
      const { permission, permissionSession, permissionRpc, getActiveTurnAdmissionWitness } =
        createCodeModePermissionFixture();
      const fileRoot = await mkdtemp(join(tmpdir(), 'happier-workflow-code-step-'));
      const fixture = await openCodeModeMcpFixture({
        featureEnabled: true,
        servers: [
          {
            ...codeModeStdioServer('records', ['count', 'write']),
            tools: { default: 'allow_all', overrides: { write: 'ask' }, loading: 'on_demand' },
          },
        ],
        profile: { scriptRunnerEnabled: true, mcpPermissionHandler: permission },
        session: { getActiveTurnAdmissionWitness },
      });
      const contextFile = join(fileRoot, 'context.json');
      await writeFile(contextFile, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);

      const controller = new AbortController();
      let connection: ScriptToolConnection | undefined;
      try {
        const connected = await connectSessionToolScript(controller.signal);
        if (!connected.ok) {
          throw new Error(`Expected session tool connection, got ${connected.errorCode}: ${connected.error}`);
        }
        connection = connected;

        const running = runWorkflowCodeStep({
          code: `
            const actions = await happier.action.spec.search({ query: 'session.title.set', limit: 1 });
            console.log('checking upstream jobs', input.repo, trigger.event);
            const record = { namespace: input.repo, key: steps.fetch.recordKey };
            const first = await mcp.records.count(record);
            const written = await mcp.records.write(record);
            return {
              outcome: 'continue',
              fingerprint: input.repo + ':' + written.content[0].text,
              summary: 'Observed new record ' + written.content[0].text,
              data: {
                actionId: actions.actionSpecs[0].id,
                counts: [first.content[0].text, written.content[0].text],
                triggerEvent: trigger.event,
              },
            };
          `,
          placement: 'machine',
          input: { repo: 'happier-dev/happier' },
          steps: { fetch: { recordKey: 'ci-run-42' } },
          trigger: { event: 'check_suite.completed' },
          connection,
          timeoutMs: 45_000,
          signal: controller.signal,
        });

        await Promise.race([
          vi.waitFor(
            () => expect(Object.keys(permissionSession.__getAgentState().requests ?? {})).toHaveLength(1),
            { timeout: 30_000 },
          ),
          running.then((res) => {
            throw new Error(`Code step completed before approval: ${JSON.stringify(res)}`);
          }),
        ]);

        const [id, request] = Object.entries(permissionSession.__getAgentState().requests ?? {})[0]!;
        expect(request).toMatchObject({ mcpTool: { server: 'records', tool: 'write' } });
        const offer = request.nativeChoices!;
        await permissionRpc.handlers.get('session.permission.respond')!({
          id,
          turnId: request.turnId,
          nativeChoice: { requirementId: offer.requirementId, choiceId: 'approved' },
          approved: true,
        });

        const result = await running;
        expect(result).toMatchObject({
          ok: true,
          output: {
            outcome: 'continue',
            fingerprint: 'happier-dev/happier:2',
            summary: 'Observed new record 2',
            data: {
              actionId: 'session.title.set',
              counts: ['1', '2'],
              triggerEvent: 'check_suite.completed',
            },
          },
          calls: [
            { operation: 'call', source: 'happier', tool: 'action.spec.search', ok: true },
            { operation: 'call', source: 'records', tool: 'count', ok: true },
            { operation: 'call', source: 'records', tool: 'write', ok: true },
          ],
        });
        expect(result.logs).toContain('checking upstream jobs happier-dev/happier check_suite.completed');
      } finally {
        controller.abort();
        await connection?.close();
        vi.unstubAllEnvs();
        await permission.reset();
        await fixture.close();
        await rm(fileRoot, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it('blocks the next call with typed refusal when runtime policy flips to explicit deny', async () => {
    let denyWrites = false;
    const deniedCause: ActionFailureCauseV1 = {
      kind: 'policy_denied',
      message: 'MCP tool records.write was explicitly denied by policy.',
    } as ActionFailureCauseV1;

    const connection: ScriptToolConnection = {
      execute: vi.fn(async (_operation, input) => {
        if (input.source === 'records' && input.tool === 'count') {
          denyWrites = true;
          return { ok: true as const, result: { count: 1 } };
        }
        if (input.source === 'records' && input.tool === 'write' && denyWrites) {
          return {
            ok: false as const,
            errorCode: 'policy_denied',
            error: 'MCP tool records.write was explicitly denied by policy.',
            failureCause: deniedCause,
          };
        }
        return { ok: true as const, result: {} };
      }),
      close: vi.fn(),
    };

    const result = await runWorkflowCodeStep({
      code: `
        await mcp.records.count({ key: 'k1' });
        await mcp.records.write({ key: 'k1' });
        return { outcome: 'continue' };
      `,
      placement: 'machine',
      connection,
      timeoutMs: 10_000,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'policy_denied',
      error: 'MCP tool records.write was explicitly denied by policy.',
      failureCause: deniedCause,
      calls: [
        { operation: 'call', source: 'records', tool: 'count', ok: true },
        { operation: 'call', source: 'records', tool: 'write', ok: false, errorCode: 'policy_denied' },
      ],
    });
  });

  it('does not claim a timeout preceded a reply when the recipient already received it', async () => {
    const received = vi.fn();
    const server = createServer((request, response) => {
      received(request.method);
      response.end();
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      const result = await runWorkflowCodeStep({
        code: `await fetch('http://127.0.0.1:${address.port}/reply', { method: 'POST' }); while (true) {}`,
        placement: 'machine',
        connection: noToolsConnection,
        timeoutMs: 2_000,
      });
      expect(received).toHaveBeenCalledWith('POST');
      expect(result).toMatchObject({ ok: false, errorCode: 'code_step_timeout', calls: [] });
      if (result.ok) throw new Error('Expected the Code worker to time out');
      expect(result.failureCause).not.toHaveProperty('nativeErrorReason', 'before_possible_reply');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('kills an infinite loop cleanly on timeout without wedging the parent process', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const startedAt = Date.now();
    const result = await runWorkflowCodeStep({
      code: 'while (true) {}',
      placement: 'machine',
      connection,
      timeoutMs: 300,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'code_step_timeout',
      failureCause: {
        phase: 'workflow.code.timeout',
        errorClass: 'Error',
        errorCode: 'code_step_timeout',
      },
    });
    expect(elapsedMs).toBeLessThan(5_000);
  });

  it.each([
    { tool: 'session.status.get', call: 'happier.session.status.get({})', beforePossibleReply: false },
    { tool: 'session.user_action.answer', call: 'happier.session.user_action.answer({})', beforePossibleReply: false },
    { tool: 'reply', call: 'mcp.external.reply({})', beforePossibleReply: false },
  ])('leaves the reply outcome uncertain after timing out with $call', async ({ tool, call, beforePossibleReply }) => {
    const result = await runWorkflowCodeStep({
      code: `await ${call}; while (true) {}`,
      placement: 'machine',
      connection: { execute: async () => ({ ok: true, result: null }), close: vi.fn() },
      timeoutMs: 1_000,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'code_step_timeout',
      calls: [{ operation: 'call', tool, ok: true }],
      failureCause: { phase: 'workflow.code.timeout', errorClass: 'Error', errorCode: 'code_step_timeout' },
    });
    if (result.ok) throw new Error('Expected the Code worker to time out');
    const cause = ActionFailureCauseV1Schema.parse(result.failureCause);
    expect('nativeErrorReason' in cause ? cause.nativeErrorReason : undefined)
      .toBe(beforePossibleReply ? 'before_possible_reply' : undefined);
  });

  it.each([
    { completion: 'return { outcome: "continue" };', expected: { ok: true, output: { outcome: 'continue' } } },
    { completion: 'throw new Error("fixture worker failure");', expected: { ok: false, error: 'fixture worker failure' } },
  ])('N2-F4: aborts unfinished tool IO when the Code worker settles ($completion)', async ({ completion, expected }) => {
    const releaseTool = Promise.withResolvers<void>();
    let toolSignal: AbortSignal | undefined;
    const connection: ScriptToolConnection = {
      execute: async (_operation, _input, signal) => {
        toolSignal = signal;
        const aborted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        await Promise.race([aborted, releaseTool.promise]);
        signal.throwIfAborted();
        return { ok: true, result: null };
      },
    };
    try {
      const result = await runWorkflowCodeStep({
        code: `void tools.search().catch(() => undefined); ${completion}`,
        placement: 'machine', connection, timeoutMs: 10_000,
      });
      expect(result).toMatchObject(expected);
      expect(toolSignal?.aborted).toBe(true);
    } finally {
      releaseTool.resolve();
    }
  });

  it('kills an infinite loop cleanly on AbortSignal cancellation', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const controller = new AbortController();
    const startedAt = Date.now();
    const timer = setTimeout(() => controller.abort(new Error('operator cancelled')), 150);
    try {
      const result = await runWorkflowCodeStep({
        code: 'while (true) {}',
        placement: 'machine',
        connection,
        timeoutMs: 30_000,
        signal: controller.signal,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(result).toMatchObject({
        ok: false,
        errorCode: 'cancelled',
      });
      expect(elapsedMs).toBeLessThan(5_000);
    } finally {
      clearTimeout(timer);
    }
  });

  it('contains process.exit(1) inside the child process without affecting the parent process', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const result = await runWorkflowCodeStep({
      code: 'process.exit(1);',
      placement: 'machine',
      connection,
      timeoutMs: 10_000,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'code_step_process_exited',
      exitCode: 1,
    });
  });

  it.each(['machine', 'sandbox'] as const)('preserves valid %s output and logs beyond the former local caps', async (placement) => {
    const { spawn } = await import('node:child_process');
    const workspaceSource = {
      kind: 'target' as const,
      // A source may name its runtime at once instead of through a promise.
      resolveJavaScriptRuntime: async () => process.execPath,
      spawn: (request: { command: string; args: readonly string[] }) => {
        const child = spawn(request.command, [...request.args], { stdio: ['pipe', 'pipe', 'pipe'] });
        return Object.assign(child, { terminateTree: async () => { child.kill('SIGKILL'); } });
      },
    };
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const data = '🙂'.repeat(70_000);
    const logs = '🙂'.repeat(20_000) + '\nlog complete\n';
    const result = await runWorkflowCodeStep({
      code: `
        await new Promise((resolve, reject) => process.stderr.write(input.logs, error => error ? reject(error) : resolve()));
        return { outcome: 'continue', data: input.data };
      `,
      placement,
      ...(placement === 'sandbox' ? { workspaceSource } : {}),
      input: { data, logs },
      connection,
      timeoutMs: 10_000,
    });
    expect(result.ok, result.ok ? undefined : `${result.errorCode}: ${result.error}`).toBe(true);
    if (!result.ok) return;
    expect(result.output.outcome).toBe('continue');
    expect(result.output.data === data).toBe(true);
    expect(Buffer.byteLength(result.logs, 'utf8')).toBe(Buffer.byteLength(logs, 'utf8'));
    expect(result.logs === logs).toBe(true);
  });

  it('rejects non-object outputs and invalid structured fields', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const invalidPrimitive = await runWorkflowCodeStep({
      code: 'return 42;',
      placement: 'machine',
      connection,
      timeoutMs: 10_000,
    });
    expect(invalidPrimitive).toMatchObject({
      ok: false,
      errorCode: 'invalid_code_step_output',
    });

    const invalidFingerprint = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work", fingerprint: { bad: true } };',
      placement: 'machine',
      connection,
      timeoutMs: 10_000,
    });
    expect(invalidFingerprint).toMatchObject({
      ok: false,
      errorCode: 'invalid_code_step_output',
    });
  });

  it('refuses shared multi-tenant Server placement with a typed refusal before spawning', async () => {
    const execute = vi.fn();
    const connection: ScriptToolConnection = { execute, close: vi.fn() };

    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work" };',
      placement: 'shared_server',
      connection,
      timeoutMs: 10_000,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'code_step_shared_server_unsupported',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('statically extracts happier.* and mcp.* tool references for visibility only', () => {
    const refs = extractCodeModeToolReferences(`
      // happier.ignored.comment()
      /* mcp.ignored.block() */
      const a = await happier.action.spec.search({ query: 'ci' });
      const b = await happier.machines.command.run({ command: 'git status' });
      const c = await mcp.github.list_workflow_runs({ repo: 'happier' });
      const d = await mcp['sentry-prod'].list_issues({ project: 'web' });
      const e = await mcp.github.list_workflow_runs({ repo: 'happier' });
      const f = await tools.call({ source: 'linear', tool: 'search_issues', args: {} });
      return { outcome: 'no_work' };
    `);

    expect(refs.happierActions).toEqual(['action.spec.search', 'machines.command.run']);
    expect(refs.mcpTools).toEqual([
      { server: 'github', tool: 'list_workflow_runs', qualified: 'mcp.github.list_workflow_runs' },
      { server: 'sentry-prod', tool: 'list_issues', qualified: 'mcp.sentry-prod.list_issues' },
      { server: 'linear', tool: 'search_issues', qualified: 'mcp.linear.search_issues' },
    ]);
    expect(refs.all).toEqual([
      'happier.action.spec.search',
      'happier.machines.command.run',
      'mcp.github.list_workflow_runs',
      'mcp.sentry-prod.list_issues',
      'mcp.linear.search_issues',
    ]);
  });

  it('does not report a runtime probe failure from an already running Code worker', async () => {
    const result = await runWorkflowCodeStep({
      code: `
        throw Object.assign(new Error('worker started'), {
          code: 'provider_unavailable',
          failureCause: {
            phase: 'workflow.code.runtime_probe', errorClass: 'Error',
            errorCode: 'provider_unavailable', httpStatus: null,
          },
        });
      `,
      placement: 'machine',
      connection: { execute: vi.fn(), close: vi.fn() },
      timeoutMs: 10_000,
    });

    expect(result).toMatchObject({ ok: false, error: 'worker started' });
    expect(result).not.toHaveProperty('failureCause.phase', 'workflow.code.runtime_probe');
  });

  it('D1-R7: launches the shipped SEA-compatible absolute .cjs worker script instead of inline -e', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "continue", data: { argv1: process.argv[1] || null, execArgv: process.execArgv } };',
      placement: 'machine',
      connection,
      timeoutMs: 10_000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const data = result.output.data as { argv1: string | null; execArgv: string[] };
    expect(typeof data.argv1).toBe('string');
    expect(data.argv1).toMatch(/workflow_code_step_worker\.cjs$/);
    expect(data.execArgv).not.toContain('-e');
  });

  it('D1-R7: registers workflow_code_step_worker.cjs in CLI_RUNTIME_SIDECAR_ENTRIES for SEA packaging', async () => {
    const { CLI_RUNTIME_SIDECAR_ENTRIES } = await import('@happier-dev/cli-common/componentArtifacts/cliRuntimeSidecars');
    expect(CLI_RUNTIME_SIDECAR_ENTRIES.some((entry) => entry.length === 1 && entry[0] === 'workflow_code_step_worker.cjs')).toBe(true);
  });

  it('D1-R6: routes sandbox placement through the accepted workspaceSource process owner and fails closed without one', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const missingSource = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work" };',
      placement: 'sandbox',
      connection,
      timeoutMs: 10_000,
    });
    expect(missingSource.ok).toBe(false);
    if (!missingSource.ok) {
      expect(missingSource.errorCode).toBe('workspace_unavailable');
    }

    const { spawn } = await import('node:child_process');
    const spawnSpy = vi.fn((req: { command: string; args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }) => {
      const child = spawn(req.command, [...req.args], {
        cwd: req.cwd,
        env: req.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return Object.assign(child, {
        terminateTree: async () => {
          child.kill('SIGKILL');
        },
      });
    });
    const workspaceSource = {
      kind: 'target' as const,
      resolveJavaScriptRuntime: async () => process.execPath,
      spawn: spawnSpy,
    };
    const result = await runWorkflowCodeStep({
      code: `
        process.stdout.write('{"stage":"check","count":1}\\n');
        const { spawnSync } = process.getBuiltinModule('node:child_process');
        const child = spawnSync(process.execPath, ['-e', \`
          process.stdout.write('{"type":"error","code":"E_CHECK","message":"diagnostic"}\\\\n');
          process.stdout.write('progress without newline');
        \`], {
          stdio: ['ignore', 'inherit', 'inherit'],
        });
        if (child.status !== 0) throw child.error ?? new Error('Progress subprocess failed');
        return { outcome: 'continue', summary: 'ran-in-sandbox' };
      `,
      placement: 'sandbox',
      workspaceSource,
      connection,
      timeoutMs: 10_000,
    });
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      output: { outcome: 'continue', summary: 'ran-in-sandbox' },
      logs: '{"stage":"check","count":1}\n'
        + '{"type":"error","code":"E_CHECK","message":"diagnostic"}\n'
        + 'progress without newline\n',
    });
  });

  it.each(['machine', 'sandbox'] as const)('settles a %s worker while a descendant retains stdio', async (placement) => {
    const { spawn } = await import('node:child_process');
    const workspaceSource = {
      kind: 'target' as const,
      resolveJavaScriptRuntime: async () => process.execPath,
      spawn: (request: { command: string; args: readonly string[] }) => {
        const child = spawn(request.command, [...request.args], { stdio: ['pipe', 'pipe', 'pipe'] });
        return Object.assign(child, { terminateTree: async () => { child.kill('SIGKILL'); } });
      },
    };
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const run = (completion: string) => runWorkflowCodeStep({
      code: `
        const { spawn } = await import('node:child_process');
        spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
        console.log('worker completed');
        ${completion}
      `,
      placement,
      ...(placement === 'sandbox' ? { workspaceSource } : {}),
      connection,
      timeoutMs: 1_000,
    });

    await expect(run('return { produced: true };')).resolves.toMatchObject({
      ok: true,
      output: { produced: true },
      logs: 'worker completed\n',
    });
    await expect(run('process.exit(7);')).resolves.toMatchObject({
      ok: false,
      errorCode: 'code_step_process_exited',
      exitCode: 7,
    });
  });

  it('D1-R10: settles cancellation promptly without hanging when a descendant process holds stdio open', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('user_cancelled')), 250);
    const startedAt = Date.now();
    try {
      const result = await runWorkflowCodeStep({
        code: `
          const { spawn } = process.getBuiltinModule('node:child_process');
          spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 10000);'], { stdio: 'inherit' });
          await new Promise(() => {});
        `,
        placement: 'machine',
        connection,
        signal: controller.signal,
        timeoutMs: 15_000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errorCode).toBe('cancelled');
      }
      expect(Date.now() - startedAt).toBeLessThan(5_000);
    } finally {
      clearTimeout(timer);
    }
  });

  it('D1-R5-STOP: cancels during preparation before spawning the worker process', async () => {
    const connection: ScriptToolConnection = { execute: vi.fn(), close: vi.fn() };
    const controller = new AbortController();
    const spawnSpy = vi.fn(() => {
      throw new Error('spawn must not be called after abort during preparation');
    });
    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "continue" };',
      placement: 'sandbox',
      connection,
      signal: controller.signal,
      timeoutMs: 10_000,
      workspaceSource: {
        kind: 'target',
        resolveJavaScriptRuntime: async () => {
          controller.abort(new Error('cancelled_during_prepare'));
          return await new Promise<string | null>(() => {});
        },
        spawn: spawnSpy as never,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('cancelled');
    }
    expect(spawnSpy).not.toHaveBeenCalled();
  });
});
