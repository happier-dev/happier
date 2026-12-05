import { describe, expect, it } from 'vitest';

import { createHerdrCoreClient } from './client';
import { withHerdrCoreApi } from './herdrCoreApi.testkit';

const clientFor = (socketPath: string) => createHerdrCoreClient({ socketPath, actionTimeoutMs: 200 });

describe.skipIf(process.platform === 'win32')('herdr-core client', () => {
  it('admits a core by its advertised generation and methods', async () => {
    await withHerdrCoreApi(async (api) => {
      await expect(clientFor(api.socketPath).assertSupportedCore()).resolves.toBeUndefined();
      api.hello.methods = api.hello.methods.filter((method) => method !== 'terminal.keys');
      await expect(clientFor(api.socketPath).assertSupportedCore()).rejects.toMatchObject({ kind: 'unsupported_core' });
      api.hello.methods.push('terminal.keys');
      api.hello.generation = 2;
      await expect(clientFor(api.socketPath).assertSupportedCore()).rejects.toMatchObject({ kind: 'unsupported_core' });
    });
  });

  it('starts a parentless terminal and reads its record', async () => {
    await withHerdrCoreApi(async (api) => {
      const client = clientFor(api.socketPath);
      const created = await client.run({ argv: ['claude'], cwd: '/repo', labels: { 'herdr.space': 'sp1' } });
      expect(created).toMatchObject({ address: 't1', state: 'live', cwd: '/repo', labels: { 'herdr.space': 'sp1' } });
      expect(api.requests.at(-1)).toMatchObject({
        method: 'terminal.run', params: { argv: ['claude'], cwd: '/repo', no_parent: true, no_notify: true },
      });
      expect(await client.get('t1')).toMatchObject({ address: 't1', pid: 4242, foreground: { pid: 4243, argv: ['claude'] } });
      expect(await client.get('t99')).toBeNull();
    });
  });

  it('carries the core error kind and classifies transport failures', async () => {
    await withHerdrCoreApi(async (api) => {
      const client = clientFor(api.socketPath);
      api.addTerminal({ address: 't1' });
      api.faults.set('terminal.send', { kind: 'blocked' });
      await expect(client.send('t1', 'hello', 200)).rejects.toMatchObject({ kind: 'blocked' });
      api.faults.set('terminal.send', 'timeout');
      await expect(client.send('t1', 'hello', 50)).rejects.toMatchObject({ kind: 'timeout' });
      api.faults.set('terminal.send', 'disconnect');
      await expect(client.send('t1', 'hello', 200)).rejects.toMatchObject({ kind: 'connection_closed' });
      await api.stop();
      await expect(client.get('t1')).rejects.toMatchObject({ kind: 'unreachable' });
    });
  });

  it('types literal input through a framed attach stream at the terminal size without submitting', async () => {
    await withHerdrCoreApi(async (api) => {
      const client = clientFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', cols: 103, rows: 96 });
      await client.writeInput((await client.get(terminal.address))!, '/model: "ö" 日本');
      expect(api.typed.get('t1')).toBe('/model: "ö" 日本');
      expect(api.requests.find((request) => request.method === 'terminal.attach')?.params)
        .toMatchObject({ terminal: 't1', cols: 103, rows: 96 });
      expect(api.requests.some((request) => request.method === 'terminal.send')).toBe(false);
      // Negotiated: not human activity, so the core's quiet period and draft detection stay untouched.
      expect(api.typedFrameKinds).toEqual([6]);

      api.hello.features = ['framed', 'attach'];
      await client.writeInput((await client.get(terminal.address))!, ' more');
      expect(api.typed.get('t1')).toBe('/model: "ö" 日本 more');
      expect(api.typedFrameKinds).toEqual([6, 0]);
    });
  });

  it('reports input as undelivered when the program ends instead of the core acknowledging the detach', async () => {
    await withHerdrCoreApi(async (api) => {
      const client = clientFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1' });
      const record = (await client.get(terminal.address))!;
      // The program exits while attached: the core closes the stream with its reason.
      api.endProgramOnAttach.add('t1');
      await expect(client.writeInput(record, 'y')).rejects.toMatchObject({ kind: 'finished' });
    });
  });

  it('closes a terminal by ending its program and removing its record, tolerating one already gone', async () => {
    await withHerdrCoreApi(async (api) => {
      const client = clientFor(api.socketPath);
      api.addTerminal({ address: 't1' });
      await client.close('t1');
      expect(api.terminals.has('t1')).toBe(false);
      await expect(client.close('t1')).resolves.toBeUndefined();
    });
  });
});
