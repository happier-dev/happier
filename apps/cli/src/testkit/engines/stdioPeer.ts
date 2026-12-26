import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginProtocolClientSpec } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { attachJsonlLineReader } from '@/agent/runtime/jsonl/attachJsonlLineReader';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';

/** Talk to the engine fixture through real child stdio and the production host reader. */
export async function spawnEngineJsonStreamPeer(
  cwd: string,
  spec: Extract<PluginProtocolClientSpec, { kind: 'jsonStream' }>,
  receive: (record: JsonValue) => Promise<void>,
) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  const connection = once(server, 'connection') as Promise<[Socket]>;
  const relay = [
    'const socket = require("node:net").connect(Number(process.argv[1]), "127.0.0.1");',
    'process.stdin.pipe(socket); socket.pipe(process.stdout);',
    'socket.on("close", () => process.exit(0)); socket.on("error", () => process.exit(1));',
  ].join(' ');
  const exec = createStablePluginExecService({
    environment: { HOME: cwd, USERPROFILE: cwd },
    signal: new AbortController().signal,
    isOccurrenceCurrent: () => true,
    resolveExecutable: async () => ({ command: process.execPath, args: ['-e', relay, String(address.port), '--'] }),
    resolvePath: async () => cwd,
  });
  try {
    const handle = await exec.clients.spawn({
      ...spec,
      launch: { ...spec.launch, args: [] },
    });
    const [socket] = await Promise.race([
      connection,
      handle.wait().then(() => { throw new Error('Fixture exited before connecting'); }),
    ]);
    attachJsonlLineReader(socket, line => {
      void receive(JSON.parse(line) as JsonValue).catch(error => socket.destroy(error));
    }, { onError: () => socket.destroy() });
    return {
      handle,
      emitLine(line: string) { socket.write(line + '\n'); },
      finish() { socket.end(); },
    };
  } finally {
    server.close();
  }
}
