import { describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';

import { parseWorkflowDocumentV1, validateWorkflowDefinition } from '@happier-dev/protocol';
import { parseWorkflowDocumentJsonIngressV1, parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { captureStdout, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

import { tryHandleWorkflowDocumentCliCommand } from './workflowDocumentCommands';

/** Ingress dialect an agent or hand-written file may carry: prompt-only string blocks. */
const INGRESS_DEFINITION = {
  version: 1,
  defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  },
  blocks: ['Summarize the current work'],
};

/** The canonical portable wrapper: the strict schema only accepts normalized definitions. */
const DOCUMENT = parseWorkflowDocumentV1({
  kind: 'happier.workflow',
  version: 1,
  definition: validateWorkflowDefinition(INGRESS_DEFINITION).normalizedDefinition,
});

function actionHarness(resultFor: (actionId: string, input: unknown) => unknown) {
  const execute = vi.fn(async (actionId: string, input: unknown) => ({
    ok: true as const,
    result: resultFor(actionId, input),
  }));
  return {
    execute,
    deps: {
      readCredentialsFn: async () => ({ token: 'hap_v1_test' } as never),
      createExecutorFn: () => ({
        resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }),
        execute,
      }),
    },
  };
}

/** The process input stream is the boundary: the command reads this stream until it is restored. */
function replaceProcessStdin(stdin: PassThrough): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin');
  if (!original) throw new Error('Expected the process to own its input stream');
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => stdin });
  return () => { Object.defineProperty(process, 'stdin', original); };
}

describe('workflow document CLI commands', () => {
  it.each(['import', 'export'] as const)('forwards compiled project targeting for file %s', async (operation) => {
    const harness = actionHarness(() => operation === 'import'
      ? { ok: true, classification: 'unsaved_definition', document: DOCUMENT }
      : { definitionId: 'definition-1', revision: { headerVersion: 1, bodyVersion: 1 },
        document: DOCUMENT, json: JSON.stringify(DOCUMENT), metadata: { title: 'Review' } });
    const output = captureStdoutJsonOutput();
    try {
      await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', operation, operation === 'import' ? 'workflow.json' : 'definition-1',
          '--machine-id', 'machine-1', '--project-directory', '/repo', '--workspace-ref-id=workspace-1', '--json'],
        readFileFn: async () => JSON.stringify(DOCUMENT),
        actionExecutionDeps: harness.deps as never,
      });
      expect(harness.execute).toHaveBeenCalledExactlyOnceWith(`workflow.definition.${operation}`,
        operation === 'import' ? { json: JSON.stringify(DOCUMENT) } : { definitionId: 'definition-1' },
        expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: 'machine-1',
          project: { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'workspace-1' } } }));
      expect(process.exitCode ?? 0).toBe(0);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it.each([
    ['--unknown'], ['--machine-id'], ['--project-directory'],
    ['--machine-id', 'machine-1', '--project-directory', '/repo', '--project-directory', '/other'],
  ])('rejects invalid compiled options before executing: %j', async (...flags) => {
    const harness = actionHarness(() => ({}));
    const output = captureStdoutJsonOutput();
    try {
      await tryHandleWorkflowDocumentCliCommand({ argv: ['workflow', 'definition', 'import', '-', '--json', ...flags],
        readStdinFn: async () => JSON.stringify(DOCUMENT), actionExecutionDeps: harness.deps as never });
      expect(harness.execute).not.toHaveBeenCalled();
      expect(output.json()).toMatchObject({ ok: false });
      expect(process.exitCode).toBe(1);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('settles interrupted stdin import without waiting for EOF or executing an Action', async () => {
    const stdin = new PassThrough();
    const restoreStdin = replaceProcessStdin(stdin);
    const controller = new AbortController();
    const harness = actionHarness(() => ({}));
    const output = captureStdoutJsonOutput();
    let settled = false;
    const command = tryHandleWorkflowDocumentCliCommand({
      argv: ['workflow', 'definition', 'import', '-', '--json'], signal: controller.signal,
      actionExecutionDeps: harness.deps as never,
    }).then(() => { settled = true; });
    try {
      stdin.write('{"kind":"happier.workflow"');
      controller.abort(new Error('Command interrupted'));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(true);
      expect(stdin.writableEnded).toBe(false);
      expect(harness.execute).not.toHaveBeenCalled();
      expect(output.json()).toMatchObject({ ok: false });
      expect(process.exitCode).toBe(1);
    } finally {
      stdin.end();
      await command;
      restoreStdin();
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('imports stdin through the canonical unsaved document Action', async () => {
    const harness = actionHarness(() => ({ ok: true, classification: 'unsaved_definition', document: DOCUMENT }));
    const stdin = new PassThrough();
    const restoreStdin = replaceProcessStdin(stdin);
    const raw = JSON.stringify(DOCUMENT).replace('Summarize the current work', 'Résumé 🦋');
    const bytes = Buffer.from(raw);
    // Split a multi-byte character across input chunks; decoding follows accumulation.
    const split = bytes.indexOf(Buffer.from('🦋')) + 1;
    stdin.write(bytes.subarray(0, split));
    stdin.end(bytes.subarray(split));
    const output = captureStdoutJsonOutput();
    try {
      expect(await tryHandleWorkflowDocumentCliCommand({
        argv: [
          'workflow', 'definition', 'import', '-',
          '--json',
        ],
        actionExecutionDeps: harness.deps as never,
      })).toBe(true);

      expect(harness.execute).toHaveBeenCalledOnce();
      expect(harness.execute).toHaveBeenCalledWith(
        'workflow.definition.import',
        { json: raw },
        expect.objectContaining({ surface: 'cli' }),
      );
      expect(output.json()).toMatchObject({
        ok: true,
        kind: 'workflow_definition_import',
        data: { classification: 'unsaved_definition', document: DOCUMENT },
      });
    } finally {
      restoreStdin();
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('passes ingress JSON intact to the canonical import Action', async () => {
    const harness = actionHarness((_actionId, input) => input);
    const output = captureStdoutJsonOutput();
    try {
      expect(await tryHandleWorkflowDocumentCliCommand({
        argv: [
          'workflow', 'definition', 'import', '-',
          '--json',
        ],
        readStdinFn: async () => JSON.stringify({
          kind: 'happier.workflow',
          version: 1,
          definition: INGRESS_DEFINITION,
        }),
        actionExecutionDeps: harness.deps as never,
      })).toBe(true);

      expect(harness.execute).toHaveBeenCalledOnce();
      expect(harness.execute).toHaveBeenCalledWith(
        'workflow.definition.import',
        {
          json: JSON.stringify({ kind: 'happier.workflow', version: 1, definition: INGRESS_DEFINITION }),
        },
        expect.objectContaining({ surface: 'cli' }),
      );
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it.each([
    ['workflow.yaml', 'kind: happier.workflow\nversion: 1\ndefinition: { version: 1, blocks: [{ kind: finish, id: done }] }\n'],
    ['-', '{ kind: happier.workflow, version: 1, definition: { version: 1, blocks: [{ kind: finish, id: done }] } }'],
  ])('imports YAML from %s through the document Action', async (path, yaml) => {
    const result = await parseWorkflowDocumentYamlIngressV1(yaml);
    const harness = actionHarness((_action, input) => 'yaml' in (input as object)
      ? { ...result, classification: 'unsaved_definition' }
      : parseWorkflowDocumentJsonIngressV1((input as { json: string }).json));
    const output = captureStdoutJsonOutput();
    try {
      await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', 'import', path, '--json'],
        readFileFn: async () => yaml,
        readStdinFn: async () => yaml,
        actionExecutionDeps: harness.deps as never,
      });
      expect(output.json()).toMatchObject({ ok: true,
        data: { document: { definition: { blocks: [{ kind: 'finish', id: 'done' }] } } } });
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it.each(['-', 'workflow.yaml'])('writes the requested YAML to %s', async (target) => {
    const yaml = await serializeWorkflowDocumentYamlV1(DOCUMENT);
    const harness = actionHarness(() => ({ document: DOCUMENT, json: JSON.stringify(DOCUMENT), yaml }));
    const writeFileFn = vi.fn(async (_path: string, _document: string) => {});
    const output = captureStdout();
    try {
      await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', 'export', 'workflow-definition-1', target, '--format', 'yaml'],
        writeFileFn,
        actionExecutionDeps: harness.deps as never,
      });
      expect(harness.execute).toHaveBeenCalledWith(
        'workflow.definition.export', { definitionId: 'workflow-definition-1', format: 'yaml' }, expect.anything(),
      );
      const content = target === '-' ? output.text() : writeFileFn.mock.calls[0]?.[1];
      expect(await parseWorkflowDocumentYamlIngressV1(content ?? '')).toEqual({ ok: true, document: DOCUMENT });
      expect(content).toBe(yaml);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it.each([
    { flags: ['--definition-id', 'definition-1'], input: { definitionId: 'definition-1' } },
    { flags: ['--workflow=builtin:review'], input: { workflow: 'builtin:review' } },
    {
      flags: ['--draft-json', JSON.stringify(DOCUMENT.definition), '--title', 'Review', '--description=Example'],
      input: { draft: DOCUMENT.definition, title: 'Review', description: 'Example' },
    },
  ])('exports a named source to the literal output path after -- ($flags)', async ({ flags, input }) => {
    const yaml = await serializeWorkflowDocumentYamlV1(DOCUMENT);
    const harness = actionHarness(() => ({ document: DOCUMENT, json: JSON.stringify(DOCUMENT), yaml }));
    const writeFileFn = vi.fn(async (_path: string, _content: string) => {});
    const output = captureStdout();
    try {
      await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', 'export', ...flags, '--format=yaml', '--', '--json'],
        writeFileFn,
        actionExecutionDeps: harness.deps as never,
      });
      expect(harness.execute).toHaveBeenCalledWith(
        'workflow.definition.export', { ...input, format: 'yaml' }, expect.anything(),
      );
      expect(writeFileFn).toHaveBeenCalledWith(expect.stringMatching(/[/\\]--json$/u), yaml);
      expect(output.text()).toBe('');
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('leaves whole-input JSON on the direct Action route', async () => {
    const harness = actionHarness(() => ({}));
    expect(await tryHandleWorkflowDocumentCliCommand({
      argv: ['workflow', 'definition', 'export', '--input-json', '{"definitionId":"definition-1"}', '--json'],
      actionExecutionDeps: harness.deps as never,
    })).toBe(false);
    expect(harness.execute).not.toHaveBeenCalled();
  });

  it('reads an import path after -- as a literal filename', async () => {
    const harness = actionHarness(() => ({ ok: true, classification: 'unsaved_definition', document: DOCUMENT }));
    const readFileFn = vi.fn(async (_path: string) => JSON.stringify(DOCUMENT));
    const output = captureStdoutJsonOutput();
    try {
      await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', 'import', '--json', '--', '--help'],
        readFileFn,
        actionExecutionDeps: harness.deps as never,
      });
      expect(readFileFn).toHaveBeenCalledWith(expect.stringMatching(/[/\\]--help$/u));
      expect(output.json()).toMatchObject({ ok: true, data: { document: DOCUMENT } });
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('exports the portable wrapper returned by the canonical export Action', async () => {
    const harness = actionHarness(() => ({
      definitionId: 'workflow-definition-1',
      revision: { headerVersion: 2, bodyVersion: 3 },
      document: DOCUMENT,
      json: JSON.stringify(DOCUMENT),
      metadata: { title: 'Review workflow' },
    }));
    const output = captureStdoutJsonOutput();
    try {
      expect(await tryHandleWorkflowDocumentCliCommand({
        argv: ['workflow', 'definition', 'export', 'workflow-definition-1'],
        readStdinFn: async () => '',
        actionExecutionDeps: harness.deps as never,
      })).toBe(true);

      expect(harness.execute).toHaveBeenCalledOnce();
      expect(harness.execute).toHaveBeenCalledWith(
        'workflow.definition.export',
        { definitionId: 'workflow-definition-1' },
        expect.objectContaining({ surface: 'cli' }),
      );
      expect(output.json()).toEqual(DOCUMENT);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('preserves the file and reports the canonical unsupported document result', async () => {
    const harness = actionHarness(() => parseWorkflowDocumentJsonIngressV1(JSON.stringify({ ...DOCUMENT, version: 2 })));
    const output = captureStdoutJsonOutput();
    try {
      expect(await tryHandleWorkflowDocumentCliCommand({
        argv: [
          'workflow', 'definition', 'import', 'future.json',
          '--json',
        ],
        readFileFn: async () => JSON.stringify({ ...DOCUMENT, version: 2 }),
        readStdinFn: async () => '',
        actionExecutionDeps: harness.deps as never,
      })).toBe(true);

      expect(harness.execute).toHaveBeenCalledOnce();
      expect(output.json()).toMatchObject({
        ok: false,
        kind: 'workflow_definition_import',
        error: { code: 'workflow_document_unsupported_version' },
      });
      expect(process.exitCode).toBe(1);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });
});
