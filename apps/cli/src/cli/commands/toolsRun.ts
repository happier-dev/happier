import { Console } from 'node:console';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { addAbortSignal } from 'node:stream';
import { parseArgs } from 'node:util';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { isShellBridgeAgentMarkerV1 } from '@/cli/actions/shellBridgeActionSurface';
import {
  createCodeModeBroker,
  runCodeModeInProcess,
  ScriptToolRefusal,
  type ScriptToolCallRecord,
  type ScriptToolConnection,
  type ScriptToolOperation,
  type ScriptToolResult,
} from '@/codeMode/runCodeModeBroker';

export type { ScriptToolConnection, ScriptToolOperation, ScriptToolResult };

/** Runs only inside the explicit CLI invocation. The Session host handles tool admission over MCP. */
export async function runToolsScript(params: Readonly<{
  argv: readonly string[];
  connect: (signal: AbortSignal, scope: Readonly<{ sessionId: string | null; directory: string }>) => Promise<ScriptToolConnection>;
  signal?: AbortSignal;
}>): Promise<void> {
  const lifetime = new AbortController();
  const signal = params.signal ? AbortSignal.any([params.signal, lifetime.signal]) : lifetime.signal;
  const cancel = () => lifetime.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const scriptConsole = new Console({ stdout: process.stderr, stderr: process.stderr });
  let calls: ScriptToolCallRecord[] = [];
  let connection: ScriptToolConnection | undefined;
  try {
    const { values, positionals } = parseArgs({
      args: params.argv.filter(arg => !isShellBridgeAgentMarkerV1(arg)), allowPositionals: true,
      options: {
        code: { type: 'string' }, raw: { type: 'boolean' }, json: { type: 'boolean' },
        'session-id': { type: 'string' }, directory: { type: 'string' },
      },
    });
    if (positionals.length !== (values.code === undefined ? 1 : 0)) {
      throw new ScriptToolRefusal({ ok: false, errorCode: 'invalid_arguments', error: 'Pass a file, - for stdin, or --code.' });
    }
    signal.throwIfAborted();
    const code = values.code ?? (positionals[0] === '-' ? await text(addAbortSignal(signal, process.stdin))
      : await readFile(positionals[0]!, { encoding: 'utf8', signal }));
    signal.throwIfAborted();
    connection = await params.connect(signal, {
      sessionId: values['session-id']?.trim() || null,
      directory: values.directory?.trim() || process.cwd(),
    });
    const broker = createCodeModeBroker({ connection, signal });
    calls = broker.calls;
    const result = await runCodeModeInProcess({ code, broker, console: scriptConsole, signal });
    signal.throwIfAborted();
    await writeJsonStdout(values.raw ? result ?? null : { ok: true, result: result ?? null, calls });
  } catch (error) {
    const code = error instanceof ScriptToolRefusal ? error.code : signal.aborted ? 'cancelled' : 'script_failed';
    process.exitCode = Math.max(Number(process.exitCode ?? 0), 1);
    await writeJsonStdout({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error),
      ...(error instanceof ScriptToolRefusal && error.failureCause ? { failureCause: error.failureCause } : {}),
    }, calls });
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    try { await connection?.close(); }
    catch { scriptConsole.error('Unable to close the tool connection.'); }
  }
}

export function refuseToolsScript(errorCode: string, error: string, failureCause?: ActionFailureCauseV1): never {
  throw new ScriptToolRefusal({ ok: false, errorCode, error, failureCause });
}
