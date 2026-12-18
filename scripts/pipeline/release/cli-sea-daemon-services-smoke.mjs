import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isSea } from 'node:sea';
import { pathToFileURL } from 'node:url';

// Run with the extracted release's happier executable. Reading the emitted
// exports keeps the input graph identical to the graph used to ship the CLI.
async function findChunkExports(root, groups) {
  const directory = join(root, 'package-dist', 'chunks');
  const matches = groups.map(() => []);
  for (const file of await readdir(directory)) {
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
    const source = await readFile(join(directory, file), 'utf8');
    const definitions = new Map();
    for (const [, bindings] of source.matchAll(/(?:^|[;}\n])export\s*\{([^{}]*)\}\s*;/g)) {
      for (const binding of bindings.split(',')) {
        const [local, exported = local] = binding.trim().split(/\s+as\s+/);
        definitions.set(exported, local);
      }
    }
    for (const [index, exports] of groups.entries()) {
      if (exports.every(name => {
        const local = definitions.get(name);
        return local && /^[\w$]+$/.test(local) && new RegExp(`(?<![\\w$])${local.replaceAll('$', '\\$')}\\s*=(?!=)`).test(source);
      })) matches[index].push(file);
    }
  }
  return matches.map((files, index) => {
    assert.equal(files.length, 1, `expected one emitted chunk exporting ${groups[index].join(', ')}; found ${files.join(', ')}`);
    return pathToFileURL(join(directory, files[0])).href;
  });
}

export async function loadCliSeaDaemonServiceProtocol(root) {
  assert.ok(isSea(), 'daemon services smoke must run inside the release SEA executable');
  assert.ok(root && isAbsolute(root), 'absolute CLI payload root required');
  const [serviceProtocolChunk, ownerMetadataChunk] = await findChunkExports(root, [
    ['AGENT_RUNTIME_DAEMON_SERVICES_PATH', 'AgentRuntimeDaemonServiceRequestV1Schema', 'AgentRuntimeDaemonServiceResponseV1Schema'],
    ['SessionOwnerMetadataV1Schema'],
  ]);
  process.stderr.write('[cli-sea-daemon-services] importing agentRuntimeDaemonServiceProtocol\n');
  const serviceProtocol = await import(serviceProtocolChunk);
  assert.equal(typeof serviceProtocol.AgentRuntimeDaemonServiceRequestV1Schema?.safeParse, 'function', 'daemon service request schema unavailable');
  assert.equal(typeof serviceProtocol.AgentRuntimeDaemonServiceResponseV1Schema?.safeParse, 'function', 'daemon service response schema unavailable');
  return { serviceProtocol, ownerMetadataChunk };
}

async function smokeDaemonServices(root, authorityPath, directory) {
  const {
    serviceProtocol: {
      AGENT_RUNTIME_DAEMON_SERVICES_PATH,
      AgentRuntimeDaemonServiceRequestV1Schema,
      AgentRuntimeDaemonServiceResponseV1Schema,
    },
    ownerMetadataChunk,
  } = await loadCliSeaDaemonServiceProtocol(root);
  assert.ok(authorityPath && isAbsolute(authorityPath), 'absolute authority path for the smoke Session required');
  assert.ok(directory && isAbsolute(directory), 'absolute workspace directory for the smoke Session required');
  const { capability, httpPort, sessionId } = JSON.parse(await readFile(authorityPath, 'utf8'));
  assert.ok(typeof capability === 'string' && typeof sessionId === 'string' && Number.isInteger(httpPort), 'invalid smoke Session authority');

  async function call(operation, resultKind) {
    const request = AgentRuntimeDaemonServiceRequestV1Schema.safeParse({
      v: 1,
      context: { token: capability, sessionId },
      operation,
    });
    assert.ok(request.success, `${operation.kind} request rejected by the shipped schema`);
    const response = await fetch(`http://127.0.0.1:${httpPort}${AGENT_RUNTIME_DAEMON_SERVICES_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-happier-daemon-token': capability },
      body: JSON.stringify(request.data),
    });
    assert.equal(response.status, 200, `${operation.kind} daemon HTTP status`);
    const result = AgentRuntimeDaemonServiceResponseV1Schema.safeParse(await response.json());
    assert.ok(result.success && result.data.ok, `${operation.kind} response rejected by the shipped schema`);
    assert.equal(result.data.result.kind, resultKind);
    process.stdout.write(`[cli-sea-daemon-services] ${operation.kind} passed\n`);
  }

  const preparationId = randomUUID();
  await call({ kind: 'voice.authority.snapshot', requestId: randomUUID() }, 'voice.authority.snapshot');
  const closePreparation = () => call({ kind: 'mcp.plugin.close', preparationId }, 'mcp.plugin.closed');
  try {
    await call({ kind: 'mcp.plugin.prepare', preparationId, directory, catalog: { bindings: [] } }, 'mcp.plugin.prepared');
  } catch (error) {
    try {
      await closePreparation();
    } catch {
      process.stderr.write('[cli-sea-daemon-services] MCP cleanup failed after prepare failure\n');
    }
    throw error;
  }
  await closePreparation();

  const { SessionOwnerMetadataV1Schema } = await import(ownerMetadataChunk);
  assert.equal(SessionOwnerMetadataV1Schema?.safeParse({ v: 1 }).success, true, 'SessionOwnerMetadataV1Schema unavailable');
  process.stdout.write('[cli-sea-daemon-services] SessionOwnerMetadataV1Schema passed\n');
}

if (import.meta.main) await smokeDaemonServices(...process.argv.slice(2));
