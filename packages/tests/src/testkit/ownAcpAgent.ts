import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * An own (custom ACP) Agent that notes whose it is and with which `OWN_AGENT_API_KEY` it started, and tells that key in
 * its answer. `starts` reads the notes, one per start.
 */
export async function createOwnAcpAgent(directory: string) {
  await mkdir(directory, { recursive: true });
  const [script, startedAs] = [join(directory, 'own-agent.mjs'), join(directory, 'started-as')];
  await writeFile(script, `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [, , whose] = process.argv;
appendFileSync(${JSON.stringify(startedAs)}, whose + ' ' + process.env.OWN_AGENT_API_KEY + '\\n');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === 'session/prompt') send({ method: 'session/update', params: { sessionId: 'own', update: { sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: JSON.stringify({ summary: 'Done by ' + whose + ' with ' + process.env.OWN_AGENT_API_KEY, deliverables: [{ id: 'one', title: 'One' }] }) } } } });
  send({ id, result: method === 'initialize' ? { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } }
    : method === 'session/new' ? { sessionId: 'own' } : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
}
`);
  return {
    /** What `agents.acp.backends.upsert` takes. */
    backend: (whose: string, key: Readonly<{ t: 'literal'; v: string }> | Readonly<{ t: 'savedSecret'; secretId: string }>) => ({
      backend: { id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command' as const, command: process.execPath, args: [script, whose] }, env: { OWN_AGENT_API_KEY: key } } }),
    target: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' },
    starts: async () => (await readFile(startedAs, 'utf8').catch(() => '')).split('\n').filter(Boolean),
  };
}
