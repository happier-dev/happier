import { describe, expect, it } from 'vitest';

import { runLoggedAgentCommand } from './vendorRecipeInstall.js';

const runtimeSpec = {
  id: 'privacy-fixture',
  title: 'Privacy fixture',
  binaryName: 'privacy-fixture',
  sourcePreferenceDefault: 'system-first' as const,
  acceptsJavaScriptFileOverride: false,
  managedInstall: null,
  manualInstallKind: 'vendor_recipe' as const,
  manualInstallRecipes: { linux: [{ cmd: 'privacy-fixture-installer', args: [] }] },
};

function makeLogCapture() {
  const commandLogs: Array<Readonly<{
    cmd: string;
    args: readonly string[];
    stdout: string;
    stderr: string;
    status: number | null;
    signal: NodeJS.Signals | null;
  }>> = [];
  const lines: string[] = [];
  return {
    commandLogs,
    lines,
    appendCommandLog: (_logPath: string, cmd: string, args: readonly string[], stdout: string, stderr: string, status: number | null, signal: NodeJS.Signals | null) => {
      commandLogs.push({ cmd, args, stdout, stderr, status, signal });
    },
    appendLogLine: (_logPath: string, line: string) => { lines.push(line); },
  };
}

function expectPublicFailure(result: Awaited<ReturnType<typeof runLoggedAgentCommand>>, errorCode: string, ...privateValues: string[]) {
  expect(result).toEqual({ ok: false, errorCode, errorMessage: expect.stringMatching(/\S/) });
  const serialized = JSON.stringify(result);
  for (const value of privateValues) {
    // Match embedded paths even when JSON escapes Windows separators.
    expect(serialized).not.toContain(JSON.stringify(value).slice(1, -1));
  }
}

describe('runLoggedAgentCommand public failure messages', () => {
  it('does not expose a missing absolute command path while retaining it in the private log', async () => {
    const privateCommandPath = '/private/install/path/vendor-installer';
    const logs = makeLogCapture();
    const result = await runLoggedAgentCommand({
      runtimeSpec,
      command: { cmd: privateCommandPath, args: [] },
      env: { PATH: '' },
      logPath: '/private/install.log',
      vendorScratchDir: null,
      runCommand: async () => ({ stdout: '', stderr: '' }),
      ...logs,
    });

    expectPublicFailure(result, 'command-not-found', privateCommandPath);
    expect(logs.lines.join('\n')).toContain(privateCommandPath);
  });

  it('does not expose a spawn error path while retaining the raw diagnostic in the private log', async () => {
    const privateCommandPath = process.execPath;
    const privateDiagnostic = `spawn ${privateCommandPath} EACCES private-install-token`;
    const logs = makeLogCapture();
    const result = await runLoggedAgentCommand({
      runtimeSpec,
      command: { cmd: privateCommandPath, args: [] },
      env: { PATH: '' },
      logPath: '/private/install.log',
      vendorScratchDir: null,
      runCommand: async () => {
        throw Object.assign(new Error(privateDiagnostic), { code: 'EACCES', stderr: privateDiagnostic });
      },
      ...logs,
    });

    expectPublicFailure(result, 'command-exec-failed', privateCommandPath, 'private-install-token');
    expect(logs.commandLogs[0]?.stderr).toContain(privateDiagnostic);
  });

  it('reports a SIGKILL without an exit status as a typed failure without forwarding stderr', async () => {
    const logs = makeLogCapture();
    const result = await runLoggedAgentCommand({
      runtimeSpec,
      command: { cmd: process.execPath, args: [] },
      env: { PATH: '' },
      logPath: '/private/install.log',
      vendorScratchDir: null,
      runCommand: async () => {
        throw Object.assign(new Error('private vendor diagnostic'), { code: null, signal: 'SIGKILL', stderr: 'private vendor diagnostic' });
      },
      ...logs,
    });

    expect(result).toMatchObject({ ok: false, errorCode: 'command-failed',
      failureCause: { phase: 'agent.install.vendor', nativeErrorReason: 'killed' } });
    expect(JSON.stringify(result)).not.toContain('private vendor diagnostic');
    expect(logs.commandLogs[0]?.stderr).toContain('private vendor diagnostic');
  });

  it('does not expose a timed-out command path while retaining command output privately', async () => {
    const privateCommandPath = process.execPath;
    const privateDiagnostic = `private install output for ${privateCommandPath}`;
    const logs = makeLogCapture();
    const result = await runLoggedAgentCommand({
      runtimeSpec,
      command: { cmd: privateCommandPath, args: [] },
      env: { PATH: '', HAPPIER_VENDOR_INSTALL_TIMEOUT_MS: '250' },
      logPath: '/private/install.log',
      vendorScratchDir: null,
      runCommand: async () => {
        throw Object.assign(new Error(`Command timed out: ${privateCommandPath}`), {
          code: 1,
          killed: true,
          signal: 'SIGKILL' as const,
          stderr: privateDiagnostic,
        });
      },
      ...logs,
    });

    expectPublicFailure(result, 'command-timed-out', privateCommandPath, 'private install output');
    expect(logs.commandLogs[0]?.stderr).toContain(privateDiagnostic);
  });
});
