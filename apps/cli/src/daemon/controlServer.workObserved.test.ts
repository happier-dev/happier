import { expect, it } from 'vitest';
import { startDaemonControlServer } from './controlServer';

it('says in its ping whether the daemon has run work, and nothing while it has not observed any yet', async () => {
  let worked: boolean | undefined;
  const server = await startDaemonControlServer({ getChildren: () => [], machineId: 'machine',
    stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
    requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'test-token', hasObservedWork: () => worked });
  const ping = async () => await (await fetch(`http://127.0.0.1:${server.port}/ping`, {
    method: 'POST', headers: { 'x-happier-daemon-token': 'test-token' } })).json();
  try {
    expect(await ping()).toEqual({ status: 'ok' });
    worked = false;
    expect(await ping()).toEqual({ status: 'ok', workObserved: false });
    worked = true;
    expect(await ping()).toEqual({ status: 'ok', workObserved: true });
  } finally { await server.stop(); }
});
