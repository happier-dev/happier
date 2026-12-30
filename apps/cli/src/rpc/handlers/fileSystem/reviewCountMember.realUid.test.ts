import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { projectActivationTarget } from '@/plugins/runtime/lifecycle/activation/targets';
import { projectAdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { bindPluginRuntimeSourceAuthority, resolvePluginSourceCustody } from '@/plugins/runtime/sourceAuthority';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { bindMemberReviewLaunch, openMemberReview } from '@/agent/runtime/bridges/executionRun/memberReviewLaunch';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST as deepSec } from '../../../../../../packages/plugins/review-deepsec/src/manifest';
import { PLUGIN_MANIFEST as clawpatch } from '../../../../../../packages/plugins/review-slices/src/manifest';
import { createFilesystemEffectChannel } from './filesystemEffectChannel';
import { prepareNativeFilesystemEffect } from './prepareNativeFilesystemEffect';

const requester = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
const identity = { kind: 'isolated' as const, separationRequired: false, requester };

function admittedCount(manifest: typeof deepSec | typeof clawpatch, rootPath: string, entryPath: string) {
  const sourceAuthority = bindPluginRuntimeSourceAuthority({
    custody: { kind: 'development', registeredRootId: rootPath }, resolvedRoot: rootPath, observedRevision: 1,
  });
  const parsed = ingestCanonicalPluginManifest(manifest, { sourceProvenance: 'registryCustodied', manifestAuthority: 'bundled_first_party' });
  if (!parsed.ok) throw new Error(parsed.diagnostics.map(diagnostic => diagnostic.message).join('\n'));
  const plugin = projectAdmittedBackgroundServicePlugin({
    target: projectActivationTarget({ pluginId: manifest.id, provenance: 'first_party', source: { kind: 'bundled' },
      manifest: parsed.manifest, manifestPath: join(rootPath, 'plugin.json'), daemonEntryPath: entryPath,
      sourceSpec: { kind: 'bundled', locator: entryPath, trustPolicy: 'local_trusted', installPolicy: 'link' } }),
    occurrenceId: createPluginRuntimeOccurrenceId(manifest.id), sourceCustody: resolvePluginSourceCustody(sourceAuthority),
    source: { kind: 'bundled', moduleId: entryPath, sourceAuthority,
      processEntry: { entryPath, rootPath, loadMode: 'immutable-js' }, load: async () => ({}) },
  });
  return { generation: 1, plugin, localId: 'count', requesterAccountId: requester.accountId, correlationId: 'guest-count' };
}

it.each([deepSec, clawpatch])('refuses $id Count before creating an operation on a single-user computer', async manifest => {
  const isolation = { read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }) };
  await expect(prepareNativeFilesystemEffect({
    signal: new AbortController().signal, identity, operationKey: 'count',
    reviewCount: admittedCount(manifest, '/bundle', '/bundle/index.mjs'),
    prepareNativeOperation: input => prepareRequesterNativeOperation({
      ...input, readMaterial() { throw new Error('Count attempted to allocate native material'); },
    }, { machine: isolation, homeServerIdentityId: 'home', machineId: 'machine', installationId: 'installation' }),
  })).rejects.toMatchObject({ code: 'machine_manage_required' });
});

it.skipIf(process.platform !== 'linux' || process.env.HAPPIER_RUN_REAL_UID_INTEGRATION !== '1')(
  'runs both Counts and reopens and stops a Hunt under the member UID', async () => {
    const root = await mkdtemp('/tmp/happier-member-count-');
    const member = join(root, 'member');
    const ownerFile = join(root, 'owner-file');
    await chmod(root, 0o755);
    await writeFile(ownerFile, 'owner', { mode: 0o600 });
    const installMemberDirectory = (path: string) => execFileSync('/usr/bin/sudo',
      ['-n', 'install', '-d', '-o', 'nobody', '-g', 'nogroup', '-m', '0700', path]);
    installMemberDirectory(member);
    try {
      const repository = join(member, 'project');
      const scratch = join(member, 'scratch');
      installMemberDirectory(repository);
      installMemberDirectory(scratch);
      const sourceRoot = resolve(__dirname, '../../../../../..');
      const dist = join(root, 'dist');
      const scripts = join(root, 'scripts');
      await mkdir(scripts);
      await copyFile(join(sourceRoot, 'apps/cli/scripts/process_tree.cjs'), join(scripts, 'process_tree.cjs'));
      const worker = join(root, 'worker.ts');
      const { SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS,
        createWorkspaceSourceResolver, readWorkspacePackages } = await import('@happier-dev/cli-common/sourceRuntimeEntries');
      await writeFile(worker, `
process.env.HOME = ${JSON.stringify(member)};
process.env.HAPPIER_HOME_DIR = ${JSON.stringify(join(member, '.happier'))};
process.env.TMPDIR = ${JSON.stringify(scratch)};
if (process.argv[2] === 'agent-launch') {
  const { readAgentLaunchFrame } = await import(${JSON.stringify(join(sourceRoot, 'apps/cli/src/daemon/agentIsolation/agentLaunchFrame.ts'))});
  const { executeAgentLaunchPayload } = await import(${JSON.stringify(join(sourceRoot, 'apps/cli/src/daemon/agentIsolation/agentLaunchShim.ts'))});
  const frame = await readAgentLaunchFrame(process.stdin, undefined, true);
  const result = await executeAgentLaunchPayload(frame, { agentHome: process.env.HOME, input: process.stdin,
    stdout: process.stdout, stderr: process.stderr, signal: new AbortController().signal });
  process.exitCode = result.code ?? 1;
} else if (process.argv[2] === 'member-review-effect') {
  const { runMemberReviewEffect } = await import(${JSON.stringify(join(sourceRoot, 'apps/cli/src/agent/runtime/bridges/executionRun/memberReviewEffect.ts'))});
  await runMemberReviewEffect(process.stdin, process.stdout, new AbortController().signal);
} else {
const { runFilesystemEffectInternal } = await import(${JSON.stringify(join(sourceRoot, 'apps/cli/src/rpc/handlers/fileSystem/filesystemEffectInternal.ts'))});
await runFilesystemEffectInternal(process.stdin, process.stdout);
}
`);
      await build({
        entryPoints: { worker, deepsec: join(sourceRoot, 'packages/plugins/review-deepsec/src/index.ts'),
          clawpatch: join(sourceRoot, 'packages/plugins/review-slices/src/index.ts') },
        outdir: dist, outExtension: { '.js': '.mjs' }, bundle: true, splitting: true, platform: 'node', format: 'esm',
        ...SOURCE_RUNTIME_OUTPUT_OPTIONS, banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER },
        define: SOURCE_RUNTIME_COMMONJS_DEFINE, tsconfig: join(sourceRoot, 'apps/cli/tsconfig.json'),
        conditions: ['happier-source'], plugins: [createWorkspaceSourceResolver({ workspacePackages: await readWorkspacePackages(sourceRoot),
          requireFromProject: createRequire(join(sourceRoot, 'apps/cli/package.json')), externalPackages: [] }),
          { name: 'legacy-commonjs-escapes', setup(builder) {
            builder.onLoad({ filter: /qrcode-terminal\/lib\/main\.js$/ }, async args => ({
              contents: (await readFile(args.path, 'utf8')).replaceAll('\\033', '\\x1b'), loader: 'js',
            }));
          } }],
        external: ['*.node'], logLevel: 'silent',
      });
      const executable = join(root, 'deepsec');
      const clawpatchExe = join(root, 'clawpatch');
      const tool = `#!/usr/bin/node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
assert.equal(process.getuid(), 65534);
assert.throws(() => fs.readFileSync(${JSON.stringify(ownerFile)}), { code: 'EACCES' });
const scratch = ${JSON.stringify(scratch)};
const args = process.argv.slice(2);
if (process.env.DEEPSEC_DATA_ROOT) {
  assert(args.includes('scan'));
  const directory = join(process.env.DEEPSEC_DATA_ROOT, 'happier-review', 'files');
  assert(directory.startsWith(scratch + '/'));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(join(directory, 'guest.json'), JSON.stringify({ filePath: 'src/guest.ts' }));
  assert.equal(fs.statSync(directory).uid, 65534);
} else {
  const directory = args[args.indexOf('--state-dir') + 1];
  if (directory.startsWith(${JSON.stringify(join(member, '.happier') + '/')})) {
    assert.equal(fs.statSync(directory).uid, 65534);
    if (args[0] === 'init') {
      fs.writeFileSync(join(directory, 'project.json'), '{}');
      fs.writeFileSync(join(directory, 'config.json'), JSON.stringify({ exclude: [], provider: {} }));
      for (const folder of ['features', 'runs', 'findings', 'locks']) fs.mkdirSync(join(directory, folder));
    } else if (args[0] === 'map') {
      const active = process.env.HUNT_STOP === 'yes';
      if (active) fs.writeFileSync(join(directory, 'features', 'guest.json'),
        JSON.stringify({ schemaVersion: 1, featureId: 'guest', status: 'pending' }));
      process.stdout.write(JSON.stringify({ features: Number(active) }));
    } else if (args[0] === 'review') {
      fs.writeFileSync(join(scratch, 'tool-pid'), String(process.pid));
      process.stderr.write('clawpatch review feature-start index=1 total=1 feature=guest\\n');
      setInterval(() => {}, 1000);
    } else {
      assert.equal(args[0], 'clean-locks');
      fs.writeFileSync(join(scratch, 'reopened'), '');
    }
    return;
  }
  assert(directory.startsWith(scratch + '/'));
  assert.equal(process.cwd(), ${JSON.stringify(repository)});
  if (args[0] === 'init') fs.mkdirSync(directory, { recursive: true });
  else if (args[0] === 'map') process.stdout.write(JSON.stringify({ features: 1 }));
  else if (args[0] === 'review' && args.includes('--dry-run')) process.stdout.write(JSON.stringify({ featureIds: ['guest'] }));
  else throw new Error('Unexpected tool call');
}
`;
      await Promise.all([executable, clawpatchExe].map(path => writeFile(path, tool, { mode: 0o755 })));

      for (const [manifest, name, unit] of [[deepSec, 'deepsec', 'files'], [clawpatch, 'clawpatch', 'slices']] as const) {
        const child = spawn('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', '/usr/bin/node', join(dist, 'worker.mjs')], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let diagnostic = '';
        child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
        const exited = once(child, 'close');
        const channel = createFilesystemEffectChannel({ input: child.stdin, output: child.stdout,
          workerExit: exited.then(([code]) => code === 0), dispose: async () => { await exited; } });
        try {
          const count = admittedCount(manifest, dist, join(dist, name + '.mjs'));
          await channel.request({ kind: 'initialize-review-count', ...count });
          await expect(channel.request({ input: { cwd: repository, options: { folder: 'src',
            ...(name === 'deepsec' ? { preferredExecutablePath: executable } : {}) } },
            ...(name === 'clawpatch' ? { managedTool: { command: clawpatchExe } } : {}),
          })).resolves.toEqual({ ok: true, value: { count: 1, unit } });
        } catch (error) {
          throw new Error(diagnostic || 'Member Count failed', { cause: error });
        } finally { await channel.dispose(); }
        expect(execFileSync('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', '/bin/ls', '-A', join(scratch, 'happier-65534')], { encoding: 'utf8' })).toBe('');
      }
      const binary = join(root, 'happier');
      await writeFile(binary, `#!/bin/sh\nexec /usr/bin/node ${join(dist, 'worker.mjs')} "$@"\n`, { mode: 0o755 });
      const admitted = admittedCount(clawpatch, dist, join(dist, 'clawpatch.mjs'));
      const exec = {} as PluginServices['exec'];
      bindMemberReviewLaunch(exec, async request => {
        const environment = { HOME: member, PATH: '/usr/bin:/bin', TMPDIR: scratch,
          HUNT_STOP: request.launch?.env?.HUNT_STOP ?? 'no', HAPPIER_HOME_DIR: join(member, '.happier') };
        return {
          launch: { ...createUnixAgentIdentityLaunch({
            managedHappierBinaryPath: binary, executable: binary, args: ['member-review-effect'], cwd: repository,
            runtimeHome: scratch, environment, selectedEnvironmentKeys: Object.keys(environment), selectedMaterials: [],
            memberIdentity: { username: 'nobody', primaryGroup: 'nogroup', agentUid: 65534, agentGid: 65534, home: member,
              homeServerIdentityId: 'home', requester, digest: 'guest', workspaceRoot: repository,
              ownershipMarker: join(member, 'binding.json') },
          }), release() {} },
          operation: { registration: { generation: admitted.generation, plugin: admitted.plugin,
            agentId: 'clawpatch', localAgentId: 'clawpatch' }, requesterAccountId: requester.accountId,
            managedTool: { command: clawpatchExe }, environmentKeys: Object.keys(environment) },
        };
      });
      for (const runId of ['first', 'reopened', 'stopped']) {
        const stopping = runId === 'stopped';
        const runtime = await openMemberReview(exec, { kind: 'create', runId, cwd: repository,
          ...(stopping ? { launchEnvironment: { values: { HUNT_STOP: 'yes' }, unset: [] } } : {}),
          profile: { pluginId: clawpatch.id, localId: 'review' }, input: { text: 'Review', structuredInput: {
            scope: 'repository', engines: {}, scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: repository },
          } } }, new AbortController().signal);
        expect(runtime).toBeDefined();
        const result = Promise.withResolvers<string>();
        const inSlice = Promise.withResolvers<void>();
        const subscription = runtime!.watch(event => {
          if (event.kind === 'run-progress' && event.reviewProgress?.kind === 'slice') inSlice.resolve();
          if (event.kind === 'run-complete' || event.kind === 'run-failed' || event.kind === 'run-cancelled') {
            result.resolve(event.kind === 'run-failed' ? JSON.stringify(event.diagnostic) : event.kind);
          }
        });
        try {
          if (stopping) {
            const started = await Promise.race([inSlice.promise.then(() => 'slice'), result.promise]);
            expect(started).toBe('slice');
            await runtime!.stop();
          }
          await expect(result.promise).resolves.toBe(stopping ? 'run-cancelled' : 'run-complete');
        }
        finally { subscription.dispose(); await runtime!.dispose(); }
      }
      execFileSync('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', '/usr/bin/test', '-f', join(scratch, 'reopened')]);
      const toolPid = Number(execFileSync('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', '/bin/cat', join(scratch, 'tool-pid')], { encoding: 'utf8' }));
      expect(() => process.kill(toolPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      expect(execFileSync('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', '/bin/ls', '-A', join(scratch, 'happier-65534')], { encoding: 'utf8' })).toBe('');
      expect(process.getuid?.()).not.toBe(65534);
      expect((await stat(ownerFile)).uid).toBe(process.getuid?.());
    } finally {
      execFileSync('/usr/bin/sudo', ['-n', 'rm', '-rf', '--', member]);
      await rm(root, { recursive: true, force: true });
    }
  // Bundling both bundled plugins and the native worker took over two minutes on the test worker.
  }, 360_000);
