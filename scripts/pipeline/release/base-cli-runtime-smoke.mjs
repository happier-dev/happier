// @ts-check

export function createBaseCliRuntimeSmokeSource({ root, targetOs }) {
  return `
    import { createRequire } from 'node:module';
    import { join } from 'node:path';

    const root = ${JSON.stringify(root)};
    const targetOs = ${JSON.stringify(targetOs)};
    const runtimeRequire = createRequire(join(root, 'runtime-smoke.cjs'));

    process.stderr.write('[release] base CLI runtime smoke: MCP transport\\n');
    const { Client, InMemoryTransport } = runtimeRequire('@modelcontextprotocol/client');
    const { McpServer } = runtimeRequire('@modelcontextprotocol/server');
    if (
      typeof Client !== 'function'
      || typeof McpServer !== 'function'
      || typeof InMemoryTransport?.createLinkedPair !== 'function'
    ) {
      throw new Error('MCP client and server CommonJS exports are unavailable');
    }
    const { z } = runtimeRequire('zod');
    const mcpServer = new McpServer({ name: 'release-runtime-smoke', version: '1.0.0' });
    mcpServer.registerTool(
      'runtime_echo',
      {
        description: 'Echoes the release runtime smoke value',
        inputSchema: z.object({ value: z.string() }),
      },
      async ({ value }) => ({ content: [{ type: 'text', text: value }] }),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: 'release-runtime-smoke', version: '1.0.0' }, { capabilities: {} });
    try {
      await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);
      await mcpClient.ping();
      const tools = await mcpClient.listTools();
      if (!tools.tools?.some((entry) => entry.name === 'runtime_echo')) {
        throw new Error('MCP server tool was not listed by the root MCP client');
      }
      const called = await mcpClient.callTool({ name: 'runtime_echo', arguments: { value: 'mcp-ok' } });
      if (!called.content?.some((entry) => entry.type === 'text' && entry.text === 'mcp-ok')) {
        throw new Error('MCP server tool call did not cross the root in-memory transport');
      }
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }

    process.stderr.write('[release] base CLI runtime smoke: sharp PNG\\n');
    const sharp = runtimeRequire('sharp');
    const png = await sharp({
      create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).png().toBuffer();
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (png.length < pngSignature.length || !png.subarray(0, pngSignature.length).equals(pngSignature)) {
      throw new Error('sharp did not encode a 1x1 PNG');
    }

    if (targetOs === 'linux') {
      const homebridgePty = runtimeRequire('@homebridge/node-pty-prebuilt-multiarch');
      if (typeof homebridgePty.spawn !== 'function') throw new Error('Homebridge PTY package did not load');
    }

    process.stderr.write('[release] base CLI runtime smoke: PTY spawn and exit\\n');
    const nodePty = runtimeRequire('node-pty');
    const command = targetOs === 'windows' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';
    // cmd's set /p prints its prompt but exits 1 at EOF; echo succeeds without input.
    const args = targetOs === 'windows'
      ? ['/d', '/s', '/c', 'echo pty-ok']
      : ['-c', 'printf pty-ok'];
    const ptyOutput = await new Promise((resolvePromise, rejectPromise) => {
      let output = '';
      let pty;
      try {
        pty = nodePty.spawn(command, args, {
          name: 'xterm-color',
          cols: 80,
          rows: 24,
          cwd: root,
          env: process.env,
        });
      } catch (error) {
        rejectPromise(error);
        return;
      }
      pty.onData((chunk) => { output += chunk; });
      pty.onExit(({ exitCode, signal }) => {
        if (exitCode !== 0) {
          rejectPromise(new Error('node-pty child failed with exit ' + exitCode + ' signal ' + signal));
          return;
        }
        resolvePromise(output);
      });
    });
    if (!ptyOutput.includes('pty-ok')) throw new Error('node-pty did not carry subprocess output');
    // ConPTY's conout worker can keep Node alive after onExit. All runtime checks,
    // including the PTY's successful exit and output, have settled before we exit.
    process.stdout.write('[release] base CLI runtime smoke passed\\n', () => process.exit(0));
  `;
}


export const cliDaemonServiceSmokePassed = '[release] SEA daemon service schema smoke passed';

export const cliSplitRuntimeSmokePassed = '[release] SEA split runtime smoke passed';

/** @param {string} root */
export function createCliSplitRuntimeSmokeSource(root) {
  return `
    import assert from 'node:assert/strict';
    import { readFile, writeFile } from 'node:fs/promises';
    import https from 'node:https';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    import { Readable, Writable } from 'node:stream';
    import { pathToFileURL } from 'node:url';

    const root = ${JSON.stringify(root)};
    const scratch = process.env.HAPPIER_HOME_DIR;
    const load = (name) => import(pathToFileURL(join(root, 'package-dist', 'runtime', name + '.mjs')).href);
    async function check(name, run) {
      try {
        await run();
        console.log('[release] SEA split runtime smoke passed: ' + name);
      } catch (error) {
        console.error('[release] SEA split runtime smoke failed: ' + name, error);
        process.exitCode = 1;
      }
    }

    const started = performance.now();
    await check('ZIP extraction', async () => {
      const { extractArchivePayloadToDirectory } = await load('archiveExtraction');
      const archivePath = join(scratch, 'tool.zip');
      const extractDir = join(scratch, 'extracted tool');
      // A stored ZIP containing tool.txt with one line of text.
      await writeFile(archivePath, Buffer.from(
        'UEsDBBQAAAAAAAAAIQB6DT1dEAAAABAAAAAIAAAAdG9vbC50eHRhcmNoaXZlIHBheWxvYWQKUEsBAhQDFAAAAAAAAAAhAHoNPV0QAAAAEAAAAAgAAAAAAAAAAAAAAIABAAAAAHRvb2wudHh0UEsFBgAAAAABAAEANgAAADYAAAAAAA==',
        'base64',
      ));
      await extractArchivePayloadToDirectory({ archivePath, archiveName: 'tool.zip', extractDir });
      assert.equal(await readFile(join(extractDir, 'tool.txt'), 'utf8'), 'archive payload\\n');
    });

    await check('Workflow YAML', async () => {
      const { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } = await load('workflowDocumentV1');
      const yaml = [
        'kind: happier.workflow',
        'version: 1',
        'definition:',
        '  version: 1',
        '  defaults:',
        '    agentTarget:',
        '      kind: agent',
        '      identity: { pluginId: happier.agent.claude, localId: claude }',
        '  blocks: [Summarize the current work]',
      ].join('\\n');
      const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
      assert.equal(parsed.ok, true, 'Workflow YAML read failed: ' + parsed.code);
      const outputPath = join(scratch, 'exported workflow.yaml');
      await writeFile(outputPath, await serializeWorkflowDocumentYamlV1(parsed.document));
      assert.deepEqual(await parseWorkflowDocumentYamlIngressV1(await readFile(outputPath, 'utf8')), parsed);
    });

    await check('push request', async () => {
      const originalRequest = https.request;
      const requests = [];
      // Answer at the HTTPS boundary so the packaged client and SDK build the real request.
      https.request = (options) => {
        const chunks = [];
        return new Writable({
          write(chunk, encoding, callback) {
            chunks.push(chunk);
            callback();
          },
          final(callback) {
            requests.push({ method: options.method, path: options.path, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
            const response = Readable.from(['{"data":[{"status":"ok"}]}']);
            response.statusCode = 200;
            response.headers = { 'content-type': 'application/json' };
            this.emit('response', response);
            callback();
          },
        });
      };
      syncBuiltinESMExports();
      try {
        const { PushNotificationClient } = await load('pushNotifications');
        const client = new PushNotificationClient('smoke', {}, 'https://smoke.invalid', 'smoke');
        const message = { to: 'ExponentPushToken[smoke]', title: 'Packaged runtime', body: 'Smoke check' };
        assert.equal((await client.sendPushNotifications([message])).acceptedCount, 1);
        assert.deepEqual(requests, [{ method: 'POST', path: '/--/api/v2/push/send', body: [message] }]);
      } finally {
        https.request = originalRequest;
        syncBuiltinESMExports();
      }
    });

    console.log('[release] SEA split runtime smoke took ' + ((performance.now() - started) / 1000).toFixed(3) + ' s');
    if (!process.exitCode) console.log(${JSON.stringify(cliSplitRuntimeSmokePassed)});
  `;
}

export function createCliDaemonServiceSmokeSource(root) {
  return `
    import { readdir, readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';

    const responses = [
      ['mcp.plugin.prepare', { kind: 'mcp.plugin.prepared', items: [] }],
      ['mcp.plugin.close', { kind: 'mcp.plugin.closed' }],
      ['voice.authority.snapshot', {
        kind: 'voice.authority.snapshot',
        agentSourceCustody: {
          kind: 'bundled_first_party',
          packagedRuntime: { kind: 'cli_version_root', versionRootId: 'runtime-smoke' },
        },
        providers: [],
      }],
    ];
    const schemaName = 'AgentRuntimeDaemonServiceResponseV1Schema';
    const chunkDir = join(${JSON.stringify(root)}, 'package-dist', 'chunks');
    const fail = (operation, error) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error('[CLI_SEA_DAEMON_SERVICE_SCHEMA] ' + operation + ' ' + schemaName + ': ' + message, { cause: error });
    };

    let schema;
    try {
      // SEA payloads preserve identifiers, but content hashes change with the build.
      // Find the defining chunk without importing unrelated chunks that could initialize it.
      const matches = [];
      for (const name of await readdir(chunkDir)) {
        if (!name.endsWith('.js')) continue;
        const path = join(chunkDir, name);
        if (/\\bAgentRuntimeDaemonServiceResponseV1Schema\\s*=/u.test(await readFile(path, 'utf8'))) matches.push(path);
      }
      if (matches.length !== 1) throw new Error('expected one defining chunk, found ' + matches.length);
      schema = (await import(pathToFileURL(matches[0]).href))[schemaName];
      if (typeof schema?.safeParse !== 'function') throw new Error('schema export is unavailable');
    } catch (error) {
      fail(responses.map(([operation]) => operation).join(', '), error);
    }

    for (const [operation, result] of responses) {
      try {
        const parsed = schema.safeParse({ ok: true, result });
        if (!parsed.success) throw parsed.error;
      } catch (error) {
        fail(operation, error);
      }
    }
    console.log(${JSON.stringify(cliDaemonServiceSmokePassed)});
  `;
}
