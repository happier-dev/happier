import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

export async function runManagedStdioCatalog({ client, sessionId, machineId, modelId, catalogInput,
  signedAction, outsiderAction }) {
  const binding = await signedAction('providers.binding.status', { sessionId, machineId });
  assert.equal(binding.data.status, 'current');
  const refused = await outsiderAction('session.status.get', { sessionId, live: true });
  assert.equal(refused.ok, false);
  assert.ok(['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));

  const tools = await client.listTools();
  assert.ok(tools.tools.some(tool => tool.name === 'action_execute'));
  const invoke = async (actionId, input) => {
    const result = await client.callTool({ name: 'action_execute', arguments: { actionId, input } });
    assert.ok(!result.isError, `${actionId} must succeed through external Stdio`);
    const payload = result.structuredContent ?? JSON.parse(result.content.find(item => item.type === 'text')?.text ?? 'null');
    return payload?.data?.execution?.result ?? payload?.data?.result?.result ?? payload?.data?.result ?? payload?.data ?? payload;
  };

  const model = item => item.id === modelId && !item.stale;
  const signedCatalog = await signedAction('providers.models.list', catalogInput);
  assert.ok(signedCatalog.data.models.some(model));
  const stdioCatalog = await invoke('providers.models.list', catalogInput);
  assert.ok(stdioCatalog.models.some(model));

  const marker = `QASTDIO${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  const sent = await invoke('session.message.send', { sessionId, localId: randomUUID(), reply: 'wait', timeoutSeconds: 90,
    message: `Reply with only ${marker}. Use no tools.` });
  const history = await signedAction('session.transcript.get', { sessionId, roles: ['assistant'] });
  const replyId = sent.outcome?.messageRef?.messageId;
  assert.equal(sent.outcome?.kind, 'answer');
  assert.ok(replyId && history.data.items.some(item => item.id === replyId && item.text?.trim() === marker));
  return { sessionId, machineId, modelId, replyId, outsiderRequest: refused.requestId, bindingRequest: binding.requestId,
    catalogRequest: signedCatalog.requestId, historyRequest: history.requestId };
}

// The fixture owns the signed profiles, current-bound managed Session and their retirement.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, 'local-home': { type: 'string' }, 'cli-entry': { type: 'string' },
    'cli-home': { type: 'string' }, 'outsider-cli-home': { type: 'string' }, server: { type: 'string' },
    session: { type: 'string' }, machine: { type: 'string' }, connection: { type: 'string' }, model: { type: 'string' },
    'check-config': { type: 'boolean' },
  } });
  if (values['check-config']) console.log('providers-managed-stdio-catalog');
  else await runFromCli(values);
}

async function runFromCli(values) {
  const { home, server, session: sessionId, machine: machineId, connection: connectionId, model: modelId } = values;
  const cliEntry = values['cli-entry'];
  const cliHome = values['cli-home'];
  const outsiderCliHome = values['outsider-cli-home'];
  assert.ok(isAbsolute(cliEntry) && isAbsolute(cliHome) && isAbsolute(outsiderCliHome));
  assert.notEqual(cliHome, outsiderCliHome);
  assert.ok(server && sessionId && machineId && connectionId && modelId);
  const canonical = new URL(home);
  const endpoint = new URL(values['local-home'] ?? home);
  for (const address of [canonical, endpoint]) {
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname) || address.hostname.endsWith('.localhost');
    assert.ok(address.protocol === 'https:' || (address.protocol === 'http:' && loopback));
  }
  const features = await fetch(new URL('/v1/features', endpoint), { redirect: 'error' });
  assert.equal(features.status, 200);
  const descriptor = (await features.json()).homeConnectionDescriptor;
  assert.equal(descriptor.homeServerIdentityId, server);
  assert.equal(new URL(descriptor.canonicalServerUrl).origin, canonical.origin);
  const args = ['--conditions=happier-source', cliEntry, '--server-url', canonical.origin, '--local-server-url', endpoint.origin];
  const runtimeRoot = resolve(cliEntry, '../../../..');
  const childEnv = profile => ({ PATH: process.env.PATH, HOME: profile, HAPPIER_HOME_DIR: profile,
    HAPPIER_NO_BROWSER_OPEN: '1', HAPPIER_HOME_CARRIER_POLICY: 'standard_only',
    HAPPIER_STACK_CLI_ROOT_DIR: resolve(runtimeRoot, 'apps/cli'), HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: cliEntry });
  const require = createRequire(cliEntry);
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const execute = promisify(execFile);
  const signed = async (profile, actionId, input, allowRefusal = false) => {
    const requestId = randomUUID();
    let stdout;
    try {
      ({ stdout } = await execute(process.execPath, [...args, 'actions', 'invoke', actionId, '--server-id', server,
        '--machine-id', machineId, '--request-id', requestId, '--input-json', JSON.stringify(input), '--yes', '--json'],
      { cwd: runtimeRoot, env: childEnv(profile) }));
    } catch (error) {
      stdout = error.stdout;
    }
    const raw = JSON.parse(stdout?.trim().split('\n').at(-1) ?? 'null');
    const data = raw?.data?.execution?.result ?? raw?.data?.result?.result ?? raw?.data?.result ?? raw?.data;
    const failure = raw?.error?.code ?? raw?.errorCode ?? data?.code;
    if (!allowRefusal) assert.equal(raw?.ok, true, `${actionId} returned ${failure ?? 'no result'}`);
    return { data, failure, ok: raw?.ok ?? false, requestId };
  };
  const client = new Client({ name: 'managed-stdio-catalog-qa', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...args, 'mcp', 'serve', '--session', sessionId],
    cwd: runtimeRoot, env: childEnv(cliHome), stderr: 'ignore' });
  let evidence;
  try {
    await client.connect(transport);
    evidence = await runManagedStdioCatalog({ client, sessionId, machineId, modelId, catalogInput: { connectionId, machineId },
      signedAction: (actionId, input) => signed(cliHome, actionId, input),
      outsiderAction: (actionId, input) => signed(outsiderCliHome, actionId, input, true),
    });
  } finally {
    const [closed] = await Promise.allSettled([client.close()]);
    if (closed.status === 'rejected') {
      console.error(JSON.stringify({ step: 'managed-stdio-catalog-close-failed', sessionId, name: closed.reason.name }));
      if (evidence) process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ step: 'managed-stdio-catalog', server, ...evidence }));
}
