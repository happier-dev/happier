import { readFile, writeFile } from 'node:fs/promises';
import { addAbortSignal } from 'node:stream';

import { printJsonEnvelope, wantsJson, writeJsonStdout, writeLineAndWaitForStdout } from '@/cli/output/jsonEnvelope';
import { assertCommandArguments, argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';

import type { ActionCliExecutionDeps } from './executeCommand';

type WorkflowDocumentCommandDeps = Readonly<{
  readFileFn: (path: string) => Promise<string | Uint8Array>;
  readStdinFn: (signal?: AbortSignal) => Promise<string | Uint8Array>;
  writeFileFn: (path: string, content: string) => Promise<void>;
  actionExecutionDeps?: Partial<ActionCliExecutionDeps>;
}>;

const DEFAULT_DEPS: WorkflowDocumentCommandDeps = {
  readFileFn: readFile,
  readStdinFn: async (signal) => {
    signal?.throwIfAborted();
    const chunks: Uint8Array[] = [];
    for await (const chunk of signal ? addAbortSignal(signal, process.stdin) : process.stdin) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks);
  },
  writeFileFn: async (path, content) => writeFile(path, content, 'utf8'),
};

function decodeUtf8(content: string | Uint8Array): string {
  if (typeof content === 'string') return content;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch (error) {
    throw new TypeError('Workflow document is not valid UTF-8', { cause: error });
  }
}

async function commandFor(path: readonly string[]) {
  const { resolveAdmittedActionCliCommand } = await import('@/cli/commandRegistry');
  const command = await resolveAdmittedActionCliCommand(path);
  if (!command || command.path.join(' ') !== path.join(' ')) {
    throw new Error(`Missing canonical Action command: ${path.join(' ')}`);
  }
  return command;
}

async function reportError(
  argv: readonly string[],
  kind: string,
  code: string,
  fields: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  if (argvBeforeOptionTerminator(argv).includes('--json')) {
    await printJsonEnvelope({
      ok: false,
      kind,
      error: { code, ...fields },
    }, { exitCode: 1 });
    return;
  }
  console.error(`Error: ${code}`);
  process.exitCode = 1;
}

function positionalAt(argv: readonly string[], index: number): string | null {
  const value = argv[index];
  return value && !value.startsWith('--') ? value : null;
}

/**
 * Thin file boundary for the canonical workflow definition Actions. The file
 * wrapper is parsed/serialized by Protocol; auth, encryption, CAS and remote
 * execution remain in the ordinary compiled Action path.
 */
export async function tryHandleWorkflowDocumentCliCommand(params: Readonly<{
  argv: readonly string[];
  readFileFn?: WorkflowDocumentCommandDeps['readFileFn'];
  readStdinFn?: WorkflowDocumentCommandDeps['readStdinFn'];
  writeFileFn?: WorkflowDocumentCommandDeps['writeFileFn'];
  actionExecutionDeps?: Partial<ActionCliExecutionDeps>;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const argv = argvBeforeOptionTerminator(params.argv);
  const operation = argv[0] === 'workflow' && argv[1] === 'definition'
    ? argv[2]
    : null;
  if (operation !== 'import' && operation !== 'export') return false;
  // Structured Action invocations need no local file adaptation.
  if (argv.some((arg) => arg === '--input-json' || arg.startsWith('--input-json='))) return false;

  const fileOperands = params.argv.slice(argv.length + 1);
  const deps = { ...DEFAULT_DEPS, ...params };
  const kind = `workflow_definition_${operation}`;
  try {
    const command = await commandFor(['workflow', 'definition', operation]);
    const usage = operation === 'import'
      ? 'happier workflow definition import <file|-> [options]'
      : 'happier workflow definition export [<definition-id> [file|-]] [options] [-- <file|->]';
    if (argv.includes('--help') || argv.includes('-h')) {
      const { buildActionCliHelpModel, renderActionCliHelpModel } = await import('./singleCommandHelp');
      console.log(renderActionCliHelpModel({ ...buildActionCliHelpModel(command), usage }));
      return true;
    }
    const [
      { describeCompiledActionCliCommandArgvPolicy, runCompiledActionCliCommand },
      { resolveAbsolutePathFromWorkingDirectory },
    ] = await Promise.all([
      import('./executeCommand'),
      import('@/utils/path/expandHomeDirPath'),
    ]);
    if (fileOperands.length > 1 || fileOperands[0] === '') throw new TypeError(usage);
    const literalFile = fileOperands[0];
    if (operation === 'import') {
      const positionalFile = positionalAt(argv, 3);
      if (positionalFile && literalFile !== undefined) throw new TypeError(usage);
      const source = positionalFile ?? literalFile;
      if (!source) throw new TypeError('Import requires <file|->.');
      const options = argv.slice(positionalFile ? 4 : 3);
      assertCommandArguments(options, { ...describeCompiledActionCliCommandArgvPolicy(command),
        startIndex: 0, maxPositionals: 0, usage });
      const raw = decodeUtf8(source === '-'
        ? await deps.readStdinFn(params.signal)
        : await deps.readFileFn(resolveAbsolutePathFromWorkingDirectory(source) ?? source));
      params.signal?.throwIfAborted();
      const { readWorkflowDocumentSourceV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
      const input = await readWorkflowDocumentSourceV1(raw);
      await runCompiledActionCliCommand({
        command,
        argv: [
          ...command.path,
          '--input-json',
          JSON.stringify(input),
          ...options,
        ],
        ...(deps.actionExecutionDeps ? { deps: deps.actionExecutionDeps } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      return true;
    }

    const definitionId = positionalAt(argv, 3);
    const positionalFile = definitionId ? positionalAt(argv, 4) : null;
    if (positionalFile && literalFile !== undefined) throw new TypeError(usage);
    const target = positionalFile ?? literalFile;
    const options = argv.slice(positionalFile ? 5 : definitionId ? 4 : 3);
    await runCompiledActionCliCommand({
      command,
      argv: [...command.path, ...(definitionId ? [`--definition-id=${definitionId}`] : []), ...options],
      ...(deps.actionExecutionDeps ? { deps: deps.actionExecutionDeps } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      consumeSuccess: async (payload) => {
        const { WorkflowActionOutputSchemasV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
        const result = WorkflowActionOutputSchemasV1['workflow.definition.export'].parse(payload);
        if (!target || target === '-') {
          if (result.yaml === undefined || wantsJson(options)) await writeJsonStdout(result.document);
          else await writeLineAndWaitForStdout(result.yaml.replace(/\n$/u, ''));
        } else {
          await deps.writeFileFn(resolveAbsolutePathFromWorkingDirectory(target) ?? target, result.yaml ?? `${result.json}\n`);
        }
        return true;
      },
    });
    return true;
  } catch (error) {
    await reportError(
      params.argv,
      kind,
      'invalid_workflow_document_command',
      error instanceof Error ? { message: error.message } : {},
    );
    return true;
  }
}
