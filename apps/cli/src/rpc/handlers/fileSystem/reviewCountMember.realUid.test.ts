import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
  'runs both bundled Count handlers, their tools, and cleanup under the member UID', async () => {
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
      const worker = join(root, 'worker.ts');
      const { SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS,
        createWorkspaceSourceResolver, readWorkspacePackages } = await import('@happier-dev/cli-common/sourceRuntimeEntries');
      await writeFile(worker, `
process.env.HOME = ${JSON.stringify(member)};
process.env.HAPPIER_HOME_DIR = ${JSON.stringify(join(member, '.happier'))};
process.env.TMPDIR = ${JSON.stringify(scratch)};
const { runFilesystemEffectInternal } = await import(${JSON.stringify(join(sourceRoot, 'apps/cli/src/rpc/handlers/fileSystem/filesystemEffectInternal.ts'))});
await runFilesystemEffectInternal(process.stdin, process.stdout);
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
      expect(process.getuid?.()).not.toBe(65534);
      expect((await stat(ownerFile)).uid).toBe(process.getuid?.());
    } finally {
      execFileSync('/usr/bin/sudo', ['-n', 'rm', '-rf', '--', member]);
      await rm(root, { recursive: true, force: true });
    }
  // Bundling both bundled plugins and the native worker took over two minutes on the test worker.
  }, 360_000);
