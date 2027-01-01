/** @moduleRealm daemon */
import { isPluginError, PluginError } from '../errors.js';
import { isRecord, type JsonValue } from '../identity.js';
import type { PluginProcessResult, PluginProtocolClientHandle } from '../services/io.js';

type CommandTimeout = Readonly<{
  afterMs: number;
  errorMessage: string;
  deferWhile?: () => boolean;
}>;

type PendingCommand = {
  writing: boolean;
  settle(result: { response: JsonValue } | { error: unknown }): void;
};

function awaitsProcessResult(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) return false;
  return error.code === 'PLUGIN_EXEC_CLIENT_EXITED'
    || (error.code === 'PLUGIN_EXEC_CLIENT_DISPOSED' && isPluginError(error)
      && isRecord(error.details) && error.details.jsonStreamCloseReason === 'eof');
}

/** Correlate `{type, id}` commands with native `{type: 'response', id}` records. */
export function createJsonStreamCommandClient(input: Readonly<{
  handle: Pick<PluginProtocolClientHandle<'jsonStream'>, 'client'>
    & Partial<Pick<PluginProtocolClientHandle<'jsonStream'>, 'wait'>>;
  readExitError(result: PluginProcessResult): Error;
  onExit?(): void;
  onEvent?(record: Readonly<Record<string, unknown>>): void;
}>): Readonly<{
  request(command: Readonly<Record<string, JsonValue>>, timeout?: CommandTimeout): Promise<JsonValue>;
  dispose(): void | Promise<void>;
}> {
  const pending = new Map<string, PendingCommand>();
  let terminalError: Error | undefined;

  function settle(id: string, result: Parameters<PendingCommand['settle']>[0]): void {
    const command = pending.get(id);
    if (!command) return;
    pending.delete(id);
    command.settle(result);
  }

  function close(error: Error, includeWriting: boolean): void {
    terminalError ??= error;
    for (const [id, command] of pending) {
      if (includeWriting || !command.writing) settle(id, { error: terminalError });
    }
  }

  const subscription = input.handle.client.subscribe(record => {
    if (!isRecord(record)) return;
    if (record.type === 'response') {
      if (typeof record.id === 'string') settle(record.id, { response: record });
    } else {
      input.onEvent?.(record);
    }
  });
  void input.handle.wait?.().then(result => {
    close(input.readExitError(result), false);
    input.onExit?.();
  }).catch(error => close(error instanceof Error ? error : new Error(String(error)), true));
  void input.handle.client.closed?.then(() => {
    if (!input.handle.wait) close(new Error('Plugin JSON stream closed'), true);
  }, error => {
    if (!input.handle.wait || !awaitsProcessResult(error)) {
      close(error instanceof Error ? error : new Error(String(error)), true);
    }
  });

  return {
    async request(command, timeout) {
      if (terminalError) throw terminalError;

      const id = globalThis.crypto.randomUUID();
      let alarm: ReturnType<typeof setTimeout> | undefined;
      const response = new Promise<JsonValue>((resolve, reject) => {
        pending.set(id, {
          writing: true,
          settle(result) {
            if (alarm) clearTimeout(alarm);
            if ('error' in result) reject(result.error);
            else resolve(result.response);
          },
        });
      });
      // The response can fail while the command write is still being observed.
      void response.catch(() => undefined);

      try {
        await input.handle.client.write({ ...command, id });
      } catch (error) {
        if (!input.handle.wait || !awaitsProcessResult(error)) {
          settle(id, { error });
          return await response;
        }
      }

      const commandState = pending.get(id);
      if (commandState) {
        commandState.writing = false;
        if (terminalError) settle(id, { error: terminalError });
        else if (timeout) {
          const schedule = () => {
            alarm = setTimeout(() => {
              if (timeout.deferWhile?.()) schedule();
              else settle(id, { error: new PluginError({
                code: 'PLUGIN_EXEC_CLIENT_REQUEST_TIMEOUT', message: timeout.errorMessage,
              }) });
            }, timeout.afterMs);
            alarm.unref?.();
          };
          schedule();
        }
      }
      return await response;
    },
    dispose() {
      close(new PluginError({ code: 'PLUGIN_EXEC_CLIENT_DISPOSED', message: 'Plugin JSON stream command client disposed' }), true);
      return subscription.dispose();
    },
  };
}
