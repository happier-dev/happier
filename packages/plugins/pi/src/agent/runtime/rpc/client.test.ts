import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { PluginProtocolClientHandle } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { describe, expect, it, vi } from 'vitest';

import { createPiJsonStreamRpcClient, type PiJsonStreamRpcExit } from './client.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function processResult(
  observed: PluginProcessResult['termination']['observed'],
  stderr = '',
): PluginProcessResult {
  return {
    termination: {
      observed,
      requestedBy: { kind: 'none' },
    },
    stdout: new Uint8Array(),
    stderr: new TextEncoder().encode(stderr),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

function createHarness(
  write: (value: JsonValue) => Promise<void>,
  isOpeningSession = false,
  closed?: Promise<void>,
) {
  const terminal = deferred<PluginProcessResult>();
  const wait = vi.fn(() => terminal.promise);
  const handle: PluginProtocolClientHandle<'jsonStream'> = {
    client: {
      write,
      ...(closed ? { closed } : {}),
      subscribe: () => ({ dispose() {} }),
      async dispose() {},
    },
    process: {
      async write() {},
      async closeStdin() {},
      async waitForExit() { return (await this.wait()).termination; },
      wait,
      onOutput: () => ({ dispose() {} }),
      async dispose() {},
    },
    wait,
    async dispose() {},
  };
  return {
    client: createPiJsonStreamRpcClient({ handle, isOpeningSession: () => isOpeningSession }),
    terminal,
    wait,
  };
}

describe('createPiJsonStreamRpcClient', () => {
  it('keeps the complete redacted startup stderr captured by the process supervisor', async () => {
    const harness = createHarness(async () => undefined, true);
    const failure = deferred<PiJsonStreamRpcExit>();
    harness.client.onExit(failure.resolve);
    const stderr = `startup failed with apiKey=private-fixture-token\n${'x'.repeat(65_536)}\nlast diagnostic line`;
    harness.terminal.resolve(processResult({ kind: 'exit', exitCode: 1 }, stderr));

    const { error } = await failure.promise;
    expect(error.readStartupStderr()).toEqual({
      stderrTail: expect.stringContaining(`${'x'.repeat(65_536)}\nlast diagnostic line`),
      stderrTruncated: false,
    });
    expect(error.readStartupStderr()?.stderrTail).not.toContain('private-fixture-token');
  });

  it('retains the native exit cause when cleanup disposes an in-flight write', async () => {
    const writeResult = deferred<void>();
    const harness = createHarness(async () => await writeResult.promise);
    const request = harness.client.send({ type: 'set_model', provider: 'openai-codex', modelId: 'gpt-6.1-sol' })
      .catch((error: unknown) => error);
    const disposed = deferred<void>();
    harness.client.onExit(() => { void harness.client.dispose().then(() => disposed.resolve()); });
    harness.terminal.resolve(processResult({ kind: 'exit', exitCode: 1 },
      'Model not found: openai-codex/gpt-6.1-sol; apiKey=private-fixture-token'));
    await disposed.promise;
    writeResult.resolve();
    const error = await request;
    expect(error).toMatchObject({ message: expect.stringContaining('Model not found: openai-codex/gpt-6.1-sol') });
    expect(String(error)).not.toContain('private-fixture-token');
  });

  it('starts the response deadline only after the transport write settles successfully', async () => {
    vi.useFakeTimers();
    try {
      const writeStarted = deferred<void>();
      const writeResult = deferred<void>();
      const harness = createHarness(async () => {
        writeStarted.resolve();
        await writeResult.promise;
      });

      const request = harness.client.send({ type: 'get_state' }, 100);
      let settled = false;
      const observed = request.then(
        (value) => {
          settled = true;
          return { ok: true as const, value };
        },
        (error: unknown) => {
          settled = true;
          return { ok: false as const, error };
        },
      );
      await writeStarted.promise;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(false);

      writeResult.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(99);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      const outcome = await observed;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error).toEqual(expect.objectContaining({ message: 'Pi get_state command timed out' }));
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a written request from the single terminal result instead of waiting for its timeout', async () => {
    const writeStarted = deferred<void>();
    const harness = createHarness(async () => {
      writeStarted.resolve();
    });
    const exits: unknown[] = [];
    harness.client.onExit((result) => exits.push(result));

    const request = harness.client.send({ type: 'get_state' }, 60_000);
    await writeStarted.promise;
    harness.terminal.resolve(processResult(
      { kind: 'exit', exitCode: 23 },
      'nested Pi child failure; apiKey=top-secret-value',
    ));

    const error = await request.catch((failure: unknown) => failure);
    expect(error).toMatchObject({
      message: expect.stringMatching(/exit code 23.*nested Pi child failure/u),
    });
    expect(error).not.toMatchObject({ message: expect.stringContaining('top-secret-value') });
    expect(exits).toEqual([expect.objectContaining({
      exitCode: 23,
      signal: null,
      error: expect.objectContaining({ message: error.message }),
    })]);
    expect(harness.wait).toHaveBeenCalledOnce();
  });

  it('lets the exact process terminal supersede a clean-EOF write rejection already racing in send', async () => {
    const writeStarted = deferred<void>();
    const harness = createHarness(async () => {
      writeStarted.resolve();
      throw new PluginError({
        code: 'PLUGIN_EXEC_CLIENT_DISPOSED',
        message: 'The transport finished reading records',
        details: { jsonStreamCloseReason: 'eof' },
      });
    });

    const request = harness.client.send({ type: 'get_state' }, 60_000);
    await writeStarted.promise;
    harness.terminal.resolve(processResult({ kind: 'signal', signal: 'SIGTERM' }));

    await expect(request).rejects.toThrow(/signal SIGTERM/u);
    expect(harness.wait).toHaveBeenCalledOnce();
  });

  it('settles explicit disposal promptly before a process result is available', async () => {
    const disposed = new PluginError({
      code: 'PLUGIN_EXEC_CLIENT_DISPOSED',
      message: 'Plugin exec client stream is closed',
    });
    const harness = createHarness(async () => { throw disposed; });

    await expect(harness.client.send({ type: 'get_state' }, 100)).rejects.toBe(disposed);
  });

  it('keeps a non-clean write failure authoritative when process termination races first', async () => {
    const writeStarted = deferred<void>();
    const writeResult = deferred<void>();
    const terminalObserved = deferred<void>();
    const writeError = new PluginError({
      code: 'PLUGIN_EXEC_CLIENT_WRITE_FAILED',
      message: 'write failed with EPIPE',
    });
    const harness = createHarness(async () => {
      writeStarted.resolve();
      await writeResult.promise;
    });
    harness.client.onExit(() => terminalObserved.resolve());

    const request = harness.client.send({ type: 'get_state' }, 60_000);
    await writeStarted.promise;
    harness.terminal.resolve(processResult({ kind: 'exit', exitCode: 25 }, 'child terminal detail'));
    await terminalObserved.promise;
    writeResult.reject(writeError);

    await expect(request).rejects.toBe(writeError);
    expect(harness.wait).toHaveBeenCalledOnce();
  });

  it('uses the captured vendor diagnostic when the stream reports exit before process settlement', async () => {
    const streamClosed = deferred<void>();
    const writeStarted = deferred<void>();
    const writeResult = deferred<void>();
    const harness = createHarness(async () => {
      writeStarted.resolve();
      await writeResult.promise;
    }, false, streamClosed.promise);

    const request = harness.client.send({ type: 'get_state' }, 60_000);
    const observed = expect(request).rejects.toThrow(/exit code 24.*native diagnostic/u);
    await writeStarted.promise;
    const streamExit = new PluginError({ code: 'PLUGIN_EXEC_CLIENT_EXITED', message: 'Plugin exec client exited' });
    streamClosed.reject(streamExit);
    writeResult.reject(streamExit);
    await Promise.resolve();
    harness.terminal.resolve(processResult({ kind: 'exit', exitCode: 24 }, 'native diagnostic'));

    await observed;
  });

  it('consumes an already-observed terminal when an in-flight write later succeeds', async () => {
    const writeStarted = deferred<void>();
    const writeResult = deferred<void>();
    const terminalObserved = deferred<void>();
    const harness = createHarness(async () => {
      writeStarted.resolve();
      await writeResult.promise;
    });
    harness.client.onExit(() => terminalObserved.resolve());

    const request = harness.client.send({ type: 'get_state' }, 60_000);
    await writeStarted.promise;
    harness.terminal.resolve(processResult({ kind: 'exit', exitCode: 26 }, 'terminal after write started'));
    await terminalObserved.promise;
    writeResult.resolve();

    await expect(request).rejects.toThrow(/exit code 26.*terminal after write started/u);
    expect(harness.wait).toHaveBeenCalledOnce();
  });

  it('preserves a failed process diagnostic while redacting its sensitive detail', async () => {
    const harness = createHarness(async () => undefined);
    const request = harness.client.send({ type: 'get_state' }, 60_000);
    harness.terminal.resolve(processResult({
      kind: 'failed',
      diagnostic: {
        code: 'PI_CHILD_BOOTSTRAP_FAILED',
        severity: 'error',
        message: 'bootstrap failed; token=top-secret-value',
      },
    }));

    const error = await request.catch((failure: unknown) => failure);
    expect(error).toMatchObject({
      message: expect.stringMatching(/PI_CHILD_BOOTSTRAP_FAILED.*bootstrap failed/u),
    });
    expect(error).not.toMatchObject({ message: expect.stringContaining('top-secret-value') });
    expect(harness.wait).toHaveBeenCalledOnce();
  });
});
