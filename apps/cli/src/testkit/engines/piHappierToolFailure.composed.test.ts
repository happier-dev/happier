import { ChildProcess } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';

import { preparePiHappierToolsExtension } from '../../../../../packages/plugins/pi/src/agent/tools/assets';
import { openSessionMcpBoundary } from '@/cli/commands/sessionMcpBoundary.testkit';
import { dispatchCli } from '@/cli/dispatch';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalContext';
import { captureStdout } from '@/testkit/logger/captureOutput';

it.runIf(supportsSessionMcpLocalTransport())('tells Pi which field is missing from a refused Happier tool call', async () => {
  const boundary = await openSessionMcpBoundary(true);
  const previousExitCode = process.exitCode;
  const nativeChildProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
  // Replace only the CLI process boundary. Generated Pi code, CLI dispatch,
  // Session transport and Happier tool validation all execute normally.
  const spawn = vi.spyOn(nativeChildProcess, 'spawn').mockImplementation((_command, args) => {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      const output = captureStdout();
      process.exitCode = undefined;
      const argv = Array.isArray(args) ? args : [];
      void dispatchCli({ args: argv, rawArgv: ['happier', ...argv], terminalRuntime: null }).then(() => {
        output.restore();
        child.stdout.end(output.text());
        child.emit('close', process.exitCode ?? 0);
      }, error => {
        output.restore();
        child.emit('error', error);
      });
    });
    return child;
  });
  syncBuiltinESMExports();
  try {
    const prepared = await preparePiHappierToolsExtension({ config: {
      v: 1, sessionId: 'owning-session', directory: process.cwd(), systemPrompt: '',
      tools: [{ name: 'change_title', title: 'Change title', description: 'Rename this Session',
        inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }],
      launch: { executablePath: process.execPath, argsPrefix: ['tools', 'call', '--source', 'happier', '--agent-bridge'] },
    } });
    try {
      const extension = await import(pathToFileURL(prepared.extensionPath).href);
      const handlers = new Map<string, () => Promise<void>>();
      const tools: { name: string; execute: (callId: string, args: unknown) => Promise<unknown> }[] = [];
      extension.default({
        registerFlag() {},
        registerCommand() {},
        getFlag: () => prepared.configPath,
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: () => Promise<void>) { handlers.set(name, handler); },
      });
      await handlers.get('session_start')?.();
      const tool = tools.find(candidate => candidate.name === 'change_title');
      if (!tool) throw new Error('Pi did not register the Happier tool');
      // Pi displays the thrown message as the failed tool result.
      const refusal = await tool.execute('pi-title', {}).catch((error: unknown) => {
        if (!(error instanceof Error)) throw error;
        return JSON.parse(error.message) as unknown;
      });
      expect(refusal).toMatchObject({
        ok: false,
        errorCode: 'invalid_parameters',
        details: { issues: [{ code: 'invalid_type', path: ['title'], expected: 'string' }] },
      });
    } finally {
      await prepared.dispose();
    }
  } finally {
    spawn.mockRestore();
    syncBuiltinESMExports();
    process.exitCode = previousExitCode;
    vi.unstubAllEnvs();
    await boundary.close();
  }
});
