// Runs under the selected checkout's existing CLI source-runtime loader.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export async function packPluginForPublication({ repoRoot, pluginRoot, version, tarball, happyHomeDir }) {
  const home = happyHomeDir ?? await mkdtemp(join(tmpdir(), 'happier-plugin-publication-host-'));
  const previousHome = process.env.HAPPIER_HOME_DIR;
  await using cleanup = new AsyncDisposableStack();
  if (!happyHomeDir) cleanup.defer(() => rm(home, { recursive: true, force: true }));
  cleanup.defer(() => {
    if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = previousHome;
  });
  process.env.HAPPIER_HOME_DIR = home;

  const loadPluginModule = relativePath => import(pathToFileURL(join(repoRoot, 'apps', 'cli', 'src', 'plugins', relativePath)).href);
  const { packLocalPlugin } = await loadPluginModule('packaging/pack.ts');
  const { normalizeNpmPackageName } = await loadPluginModule('distribution/npm/normalize.ts');
  const { createDaemonNpmPluginChangePreparer } = await loadPluginModule('daemon/npmChangePreparer.ts');
  const { createDaemonPluginChangeService } = await loadPluginModule('daemon/changeService.ts');
  const { createPluginRegistryStateStore } = await loadPluginModule('store/registry/currentState.ts');
  const { createPluginReloadController } = await loadPluginModule('runtime/reload/controller.ts');
  const { createDaemonPluginRegistryRuntimeLifecycle } = await loadPluginModule('runtime/reload/registryRuntimeLifecycle.ts');
  const { resolveExecutablePluginRuntimeRegistry } = await loadPluginModule('runtime/resolveExecutablePluginRuntimeRegistry.ts');

  const packed = await packLocalPlugin({ locator: pluginRoot, outPath: tarball, publication: { version } });
  if (!packed.ok) throw new Error(`Plugin pack rejected: ${packed.diagnostics.map(value => `${value.code}: ${value.message}`).join('; ')}`);
  const packageJson = JSON.parse(await readFile(join(packed.packageRootPath, 'package.json'), 'utf8'));
  const name = normalizeNpmPackageName(packageJson.name);
  const packagePath = '/' + encodeURIComponent(name);
  const artifactPath = '/tarballs/plugin.tgz';
  const bytes = await readFile(packed.archivePath);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');

  let origin;
  const server = cleanup.use(createServer((request, response) => {
    if (request.url === artifactPath) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
      response.end(bytes);
    } else if (request.url === packagePath) {
      const dist = { tarball: origin + artifactPath, integrity };
      const entry = { name, version: packed.version, dist };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ name, 'dist-tags': { latest: packed.version }, versions: { [packed.version]: entry } }));
    } else {
      response.writeHead(404).end();
    }
  }));
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  origin = 'http://127.0.0.1:' + server.address().port;

  const reloadController = createPluginReloadController({ happyHomeDir: home });
  cleanup.defer(() => reloadController.shutdown());
  const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir: home, reloadController });
  await createPluginRegistryStateStore({ happyHomeDir: home, runtimeLifecycle }).initialize();
  const changes = createDaemonPluginChangeService({
    prepare: createDaemonNpmPluginChangePreparer({ happyHomeDir: home, runtimeLifecycle }),
  });
  cleanup.defer(() => changes.shutdown());
  const initial = await reloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ happyHomeDir: home }),
  });
  await initial.release();

  const requested = await changes.requestPluginChange({
    kind: 'installNpm', packageName: name, selector: packed.version, registryOrigin: origin,
  });
  if (requested.kind !== 'reviewRequired') throw new Error(`Plugin temporary-host install rejected (${requested.kind}): ${requested.code ?? requested.message ?? ''}`);
  const installed = await changes.decidePluginChange({
    pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust',
  });
  if (installed.kind !== 'committed') throw new Error(`Plugin temporary-host install rejected (${installed.kind}): ${installed.code ?? installed.message ?? ''}`);
  return packed;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { 'repo-root': { type: 'string' }, 'plugin-root': { type: 'string' }, version: { type: 'string' }, tarball: { type: 'string' } } });
  await packPluginForPublication({ repoRoot: values['repo-root'], pluginRoot: values['plugin-root'], version: values.version, tarball: values.tarball });
}
