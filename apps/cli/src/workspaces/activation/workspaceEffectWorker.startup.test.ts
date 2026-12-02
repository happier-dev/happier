import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';

import { expect, it } from 'vitest';

import { createBackgroundServiceProcessServiceHost } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBridge';
import { createBackgroundServiceProcessFrameDecoder, encodeBackgroundServiceProcessFrame, parseBackgroundServiceProcessMessage } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessProtocol';
import { withTempDir } from '@/testkit/fs/tempDir';

it('requests native Sync configuration before loading the native Sync implementation', async () => {
  const repo = resolve(import.meta.dirname, '../../../../..');
  const entrypoint = resolve(repo, 'apps/cli/src/index.ts');
  const trace = `
    import { writeSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      if (/\\/(?:workspaces\\/activation\\/privateProjectSyncEffect|cli\\/(?:dispatch|bootstrap)|machines\\/transfer\\/directPeerTransport)\\.ts$/.test(url)) {
        writeSync(2, 'loaded ' + url.split('/').at(-1) + '\\n');
      }
      return next(url, context);
    } });
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...args) => {
      writeSync(2, 'sent a frame\\n');
      return write(chunk, ...args);
    };
  `;
  await withTempDir('workspace-effect-startup-', async cwd => {
    const child = spawn(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--import', 'data:text/javascript,' + encodeURIComponent(trace), entrypoint, 'workspace-effect',
    ], { cwd, env: { PATH: process.env.PATH, HOME: cwd, HAPPIER_HOME_DIR: cwd, NODE_DISABLE_COMPILE_CACHE: '1' } });
    const closed = once(child, 'close');
    const decoder = createBackgroundServiceProcessFrameDecoder();
    const send = (value: unknown) => child.stdin.write(encodeBackgroundServiceProcessFrame(value));
    const received = { configuration: false };
    const services = createBackgroundServiceProcessServiceHost({
      signal: new AbortController().signal,
      send: message => send({ kind: 'services', message }),
      services: {
        readNativeSyncConfiguration: async () => {
          received.configuration = true;
          return {
            configuration: { serverId: 'home', machineId: 'host', accountId: 'member',
              snapshot: { workspaceRefs: [], relationships: [] }, agent: { executablePath: '/fixture-agent' } },
            network: {},
          };
        },
        completeNativeSync: async () => {},
      },
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    try {
      send({ kind: 'run', id: 'guest-sync',
        context: { kind: 'native_sync', memberHome: cwd, checkout: { workspaceRoot: cwd, workspaceRefId: 'target', request: {
          source: { kind: 'directory' }, materialization: { kind: 'sync', targetPath: resolve(cwd, 'target') },
        } } },
        services: services.description,
      });
      for await (const chunk of child.stdout) {
        for (const raw of decoder.push(chunk)) {
          const message = parseBackgroundServiceProcessMessage(raw);
          if (message.kind === 'services') services.receive(message.message);
          if (message.kind === 'settled') child.stdin.end();
        }
      }
      const [exitCode] = await closed;
      expect(exitCode, stderr).toBe(0);
      expect(received.configuration, stderr).toBe(true);
      expect(stderr.split('\n')[0]).toBe('sent a frame');
      expect(stderr).not.toMatch(/loaded (dispatch|bootstrap|directPeerTransport)\.ts/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await services.dispose();
      await closed;
    }
  });
}, 30_000);
