import { createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';

import * as mutagen from '@happier-dev/cli-common/firstPartyRuntime/mutagenEngineArtifact';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime/installLayoutContract';
import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime/resolveInstalledComponentPaths';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

import { expect, it } from 'vitest';

import { createBackgroundServiceProcessServiceHost } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBridge';
import { createBackgroundServiceProcessFrameDecoder, encodeBackgroundServiceProcessFrame, parseBackgroundServiceProcessMessage } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessProtocol';
import { withTempDir } from '@/testkit/fs/tempDir';

async function prepareMutagenFixture(home: string) {
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
  const channel = 'publicdev';
  const target = mutagen.resolveMutagenEngineArtifactTarget();
  const version = mutagen.MUTAGEN_ENGINE_VERSION;
  const releaseTag = mutagen.resolveMutagenEngineReleaseTag(version);
  const policyInput = { v: 1 as const, selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] } as const;
  const contentPolicy = { ...policyInput, policyDigest: computeWorkspaceSyncPolicyDigest(policyInput) };
  const controllerIdentity = { machineId: 'host', installationId: 'host-installation' };
  const installEnv = { [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: home, HAPPIER_HOME_DIR: home, HOME: home };
  const { currentPath } = resolveInstalledFirstPartyComponentPaths({ componentId: 'mutagen-engine', channel, processEnv: installEnv });
  const binaryPaths = mutagen.resolveMutagenEngineArtifactPaths(currentPath, target);
  const binaryEntries = [[binaryPaths.managerPath, 'manager fixture'], [binaryPaths.agentPath, 'agent fixture']] as const;
  const relative = (path: string) => path.slice(currentPath.length + 1).replaceAll('\\', '/');
  const entries: readonly (readonly [string, string])[] = [...binaryEntries, [binaryPaths.mutagenLicensePath, 'MIT License and Server Side Public License'],
    [binaryPaths.ssplLicensePath, 'Server Side Public License Version 1'], [binaryPaths.thirdPartyNoticesPath, 'Benchmark fixture notice'],
    [binaryPaths.manifestPath, JSON.stringify({
      format: mutagen.MUTAGEN_ENGINE_ARTIFACT_FORMAT, schemaVersion: 1, component: 'mutagen-engine', engineVersion: version,
      forkCommit: mutagen.MUTAGEN_ENGINE_FORK_RELEASE_COMMIT, sourceRepository: 'https://github.com/happier-dev/mutagen',
      sourceTag: releaseTag, sourceArchive: 'happier-mutagen-source-' + releaseTag + '.tar.gz',
      forkBranch: mutagen.MUTAGEN_ENGINE_FORK_BRANCH, transportSpikeCommit: mutagen.MUTAGEN_ENGINE_TRANSPORT_SPIKE_COMMIT,
      upstreamTag: mutagen.MUTAGEN_ENGINE_UPSTREAM_TAG, upstreamCommit: mutagen.MUTAGEN_ENGINE_UPSTREAM_COMMIT,
      toolchain: { go: mutagen.MUTAGEN_ENGINE_GO_VERSION, goChecksum: mutagen.MUTAGEN_ENGINE_GO_DISTRIBUTION_SHA256[target] },
      protocolEpoch: mutagen.MUTAGEN_ENGINE_PROTOCOL_EPOCH, targetTriple: target,
      managerPath: relative(binaryPaths.managerPath), agentPath: relative(binaryPaths.agentPath),
      licensePolicy: 'mixed-mit-sspl', ssplEnabled: true, buildTags: ['mutagensidecar','mutagensspl','mutagenagent'],
      managerBuildTags: ['mutagensidecar','mutagensspl'], agentBuildTags: ['mutagenagent','mutagensspl'],
      cgoEnabled: target.startsWith('darwin-'), watcher: target.startsWith('darwin-') ? 'fsevents' : target.startsWith('windows-') ? 'native' : 'polling', managerSha256: sha256(binaryEntries[0][1]), agentSha256: sha256(binaryEntries[1][1]), releaseTag,
    })]];
  for (const [file, body] of entries) {
    await mkdir(resolve(file, '..'), { recursive: true });
    await writeFile(file, body, { mode: 0o755 });
  }
  await writeFile(binaryPaths.checksumsPath, entries.map(([path, body]) => sha256(body)+'  '+relative(path)).join('\n')+'\n');
  return { agentPath: binaryPaths.agentPath, installEnv, channel, contentPolicy, controllerIdentity };
}

it('serves the first frame and a Prepared Copy-once native port within the import budget', async () => {
  const repo = resolve(import.meta.dirname, '../../../../..');
  const entrypoint = resolve(repo, 'apps/cli/src/index.ts');
  const trace = `
    import { writeSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    let loaded = 0;
    registerHooks({ load(url, context, next) {
      loaded++;
      if (/\\/(?:activation\\/(?:privateProjectSyncEffect|materializeProjectCheckout)|cli\\/(?:dispatch|bootstrap)|transfer\\/directPeerTransport|actions\\/actionSpecs|firstPartyRuntime\\/index|projectSetup\\/projectCheckoutRemoval|scm\\/scmBackendCatalog)\\.ts$/.test(url)) {
        writeSync(2, 'loaded ' + url + '\\n');
      }
      return next(url, context);
    } });
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...args) => {
      writeSync(2, 'sent a frame with ' + loaded + ' modules\\n');
      return write(chunk, ...args);
    };
  `;
  await withTempDir('workspace-effect-startup-', async directory => {
    const cwd = await realpath(directory);
    const fixture = await prepareMutagenFixture(cwd);
    const targetRoot = resolve(cwd, 'target');
    await mkdir(targetRoot);
    const child = spawn(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--import', 'data:text/javascript,' + encodeURIComponent(trace), entrypoint, 'workspace-effect',
    ], { cwd, env: { ...fixture.installEnv, PATH: process.env.PATH, NODE_DISABLE_COMPILE_CACHE: '1' } });
    const closed = once(child, 'close');
    const decoder = createBackgroundServiceProcessFrameDecoder();
    const send = (value: unknown) => child.stdin.write(encodeBackgroundServiceProcessFrame(value));
    let receivedPort: { agentExecutablePath: string } | undefined;
    let failure: unknown;
    const services = createBackgroundServiceProcessServiceHost({
      signal: new AbortController().signal,
      send: message => send({ kind: 'services', message }),
      services: {
        readNativeSyncConfiguration: async () => {
          return {
            configuration: { serverId: 'home', machineId: 'host', accountId: 'member',
              snapshot: { workspaceRefs: [
                { id: 'target', serverId: 'home', v: 2, kind: 'managed', managedId: 'guest', controller: fixture.controllerIdentity, rootPath: targetRoot, createdAtMs: 1 },
                { id: 'source', serverId: 'home', machineId: 'remote', rootPath: '/remote/source', createdAtMs: 1 },
              ], relationships: [] }, localManagedTarget: { managedId: 'guest', controller: fixture.controllerIdentity },
              agent: { releaseChannel: fixture.channel } },
            network: {},
          };
        },
        completeNativeSync: async (port: { agentExecutablePath: string }) => { receivedPort = port; },
        fail: async (error: unknown) => { failure = error; },
      },
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    try {
      send({ kind: 'run', id: 'guest-sync',
        context: { kind: 'native_sync', memberHome: cwd, checkout: { workspaceRoot: cwd, workspaceRefId: 'target', existingRootPath: targetRoot, request: {
          source: { kind: 'workspace', workspaceId: 'source' }, materialization: { kind: 'sync', targetPath: targetRoot,
            workspaceAction: { kind: 'copy_once', contentPolicy: fixture.contentPolicy } },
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
      expect(failure).toBeUndefined();
      expect(receivedPort?.agentExecutablePath).toBe(fixture.agentPath);
      expect(stderr.split('\n')[0]).toMatch(/^sent a frame with \d+ modules$/u);
      const portModuleCount = Math.max(...[...stderr.matchAll(/sent a frame with (\d+) modules/gu)].map(match => Number(match[1])));
      expect(portModuleCount).toBeGreaterThan(0);
      // Source mode loads individual schema files. The compiled worker has a separate 250-module benchmark.
      expect(portModuleCount).toBeLessThan(850);
      const imports = stderr.split('\n').filter(line => line.startsWith('loaded '));
      expect(imports.map(line => line.split('/').at(-1))).toEqual(['privateProjectSyncEffect.ts']);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await services.dispose();
      await closed;
    }
  });
}, 30_000);
