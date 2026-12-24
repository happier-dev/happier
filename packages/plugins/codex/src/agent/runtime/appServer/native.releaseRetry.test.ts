import { expect, it, vi } from 'vitest';
import type { DisposableCodexAppServerClient } from './client.js';
import { createCodexNativeEventFixture } from './client.test-support.js';
import { createCodexNativeAppServerSessionRuntime } from './native.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime } from './runtime.js';

// Only the App Server connection and its process are replaced; both runtime owners are real.
async function open(onDispose?: () => void) {
  const releaseConnection = vi.fn(async (): Promise<void> => undefined);
  const releaseServer = vi.fn(async (): Promise<void> => undefined);
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: createCodexNativeEventFixture().onNativeEvent,
    launchFeatures: { realtimeConversationAdvertised: false },
    request: async method => method === 'thread/start' ? { thread: { id: 'main' } } : {},
    notify: async () => {}, registerNotificationHandler: () => () => {}, registerRequestHandler: () => () => {},
    onExit: () => () => {}, dispose: releaseConnection,
  };
  const core = createCodexAppServerRuntime({ happierSessionId: 'session', directory: '/workspace',
    host: { baseProcessEnv: {}, logger: { debug: vi.fn(), warn: vi.fn() }, createClient: async () => client, dispose: releaseServer } });
  await startCodexAppServerRuntime(core);
  return { runtime: createCodexNativeAppServerSessionRuntime(core, 'session', undefined, onDispose), releaseConnection, releaseServer };
}

it.each(['releaseConnection', 'releaseServer'] as const)('a second Stop releases what the first could not (%s)', async failing => {
  const session = await open();
  const refused = new Error('Codex did not end');
  session[failing].mockRejectedValueOnce(refused);

  await expect(Promise.allSettled([session.runtime.dispose('session_closed'), session.runtime.dispose('session_closed')]))
    .resolves.toEqual([{ status: 'rejected', reason: refused }, { status: 'rejected', reason: refused }]);
  expect(session[failing]).toHaveBeenCalledOnce();

  const ending = Promise.withResolvers<void>();
  let running = true;
  session[failing].mockImplementationOnce(async () => { await ending.promise; running = false; });
  const bothStops = Promise.all([session.runtime.dispose('session_closed'), session.runtime.dispose('session_closed')]);
  await vi.waitFor(() => expect(session[failing]).toHaveBeenCalledTimes(2));
  ending.resolve();
  await bothStops;
  expect(running).toBe(false);
  await session.runtime.dispose('session_closed');
  expect(session[failing]).toHaveBeenCalledTimes(2);
  const released = failing === 'releaseServer' ? session.releaseConnection : session.releaseServer;
  expect(released).toHaveBeenCalledOnce();
});

it('releases Codex even when the Session could not let go of its controls', async () => {
  const refused = new Error('Controls refused');
  const session = await open(() => { throw refused; });
  await expect(session.runtime.dispose('session_closed')).rejects.toBe(refused);
  expect(session.releaseServer).toHaveBeenCalledOnce();
  expect(session.releaseConnection).toHaveBeenCalledOnce();
});
