import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import '../../../packages/cli-common/registerSourceRuntime.mjs';

const { buildRunnerBinaries } = await import('./build-runner-binaries.mjs');

test('Runner applies the release version before building shared dependencies and packaging', { skip: process.platform === 'win32' }, async (t) => {
  const repoRoot = await mkdtemp(join(tmpdir(), 'runner-build-contract-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const cliPackage = 'apps/cli/package.json';
  const originalPackage = '{"name":"@happier-dev/cli","version":"0.3.0-alpha.1"}\n';
  const version = '0.3.0-alpha.1232';
  const result = 'Runner compiler received the prepared release version';
  async function write(path, contents, mode) {
    const file = join(repoRoot, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents, { mode });
  }

  await write(cliPackage, originalPackage);
  await write('apps/cli/src/ephemeralRunner/main.ts', '');
  await write('apps/cli/runner-native-shell/tauri.conf.json', '{}');
  await write('apps/stack/scripts/provision/.bun-version', '1.4.4\n');
  await write('packages/iroh-native/scripts/build-node-addon.mjs', `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    export async function buildNodeAddon({ packageDir }) {
      mkdirSync(join(packageDir, 'native'));
      writeFileSync(join(packageDir, 'native', 'fixture.node'), '');
    }
  `);
  await write('apps/cli/scripts/buildSharedDeps.mjs', `
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    export async function buildBundledWorkspaceDependenciesForCli({ repoRoot, publicationMode, deferPluginBuildToGenerator }) {
      const cli = join(repoRoot, 'apps', 'cli');
      assert.equal(JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).version, '${version}');
      assert.ok(existsSync(join(repoRoot, 'packages', 'iroh-native', 'native', 'fixture.node')), 'the closure needs the native Iroh files');
      assert.equal(publicationMode, 'artifact');
      assert.equal(deferPluginBuildToGenerator, true);
      writeFileSync(join(cli, 'prepared-version'), '${version}', { flag: 'wx' });
    }
  `);

  // The actual Runner command runs up to the external compiler. The shared build fixture
  // records the applied version, then the compiler process requires that output.
  await write('bin/cargo', '#!/bin/sh\nexit 0\n', 0o755);
  await write('bin/bun', `#!/bin/sh
if [ "$1" = --version ]; then
  echo 1.4.4
  exit 0
fi
test "$(cat prepared-version)" = "${version}" || exit 81
echo '${result}' >&2
exit 82
`, 0o755);
  const previous = { PATH: process.env.PATH, HAPPIER_BUN_PATH: process.env.HAPPIER_BUN_PATH };
  process.env.PATH = [join(repoRoot, 'bin'), previous.PATH].join(delimiter);
  process.env.HAPPIER_BUN_PATH = join(repoRoot, 'bin', 'bun');
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  await assert.rejects(
    buildRunnerBinaries({ repoRoot, args: ['--channel', 'alpha', '--version', version, '--targets', 'linux-x64'] }),
    new RegExp(result),
  );
  assert.equal(await readFile(join(repoRoot, cliPackage), 'utf8'), originalPackage);
});
