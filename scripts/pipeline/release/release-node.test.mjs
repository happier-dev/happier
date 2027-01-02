import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createReleaseNodeExecutor, runReleaseProcess } from './release-node.mjs';
import { RELEASE_NODES } from './release-graph.mjs';

test('release processes can run the Windows Corepack shim installed on PATH', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'release corepack-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const shim = '@if not "%~1 %~2"=="yarn install" exit /b 42\r\n@echo installed>installed.txt\r\n';
  await writeFile(join(cwd, 'corepack.cmd'), shim);

  const nativeWindows = process.platform === 'win32';
  const env = { ...process.env, PATH: cwd, PATHEXT: '.CMD' };
  if (!nativeWindows) {
    // Stand in for cmd.exe at the OS boundary while keeping command resolution and spawning real.
    const cmd = join(cwd, 'cmd.exe');
    await writeFile(cmd, [
      '#!/bin/sh',
      'test "$1 $2 $3" = "/d /s /c" || exit 42',
      'case "$4" in *corepack.cmd*yarn*install*) echo installed > installed.txt ;; *) exit 42 ;; esac',
    ].join('\n'), { mode: 0o755 });
    env.COMSPEC = cmd;
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', original));
    Object.defineProperty(process, 'platform', { value: 'win32' });
  }
  await runReleaseProcess('corepack', ['yarn', 'install'], { cwd, env });
  assert.equal((await readFile(join(cwd, 'installed.txt'), 'utf8')).trim(), 'installed');
});

test('CLI verification refuses a published tag whose downloaded assets lack the signed envelope', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-verify-node-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const controlRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const sourceSha = 'a'.repeat(40);
  const version = '1.2.3-dev.1';
  const tag = `cli-v${version}`;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith(`/releases/tags/${tag}`)) return Response.json({ draft: false });
    if (url.endsWith(`/git/ref/tags/${tag}`)) return Response.json({ object: { type: 'commit', sha: sourceSha } });
    throw new Error(`Unexpected GitHub request ${url}`);
  });
  const snapshot = JSON.stringify({ id: 1, tag_name: tag, draft: false, assets: [{ id: 2, name: 'unsigned.tar.gz' }] });
  await writeFile(join(operationDir, 'gh'), `#!/bin/sh
case "$2" in
  */releases/assets/2) printf '%s' 'payload' ;;
  */releases/tags/${tag}|*/releases/1) printf '%s' '${snapshot}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}` };
  const { execute: verify } = createReleaseNodeExecutor({
    controlRoot, candidateRoot: () => assert.fail('verification cannot build the candidate'),
    trustedRoot: async () => controlRoot,
    env, secrets: async () => ({ env: { ...env, GH_TOKEN: 'fixture', GITHUB_TOKEN: 'fixture' }, secretValues: [] }),
    artifactDir: () => operationDir,
  });
  await assert.rejects(verify({ id: 'cli:verify' }, { admitted: {
    sourceSha, repository: 'happier-dev/happier', environment: 'dev', versions: { cli: version },
  } }), /missing checksums-happier-v1\.2\.3-dev\.1\.txt or its Minisign signature/u);
});

test('the desktop setup check reads published releases with the job token and gets no release secret', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-desktop-validate-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const validation = join(operationDir, 'scripts/pipeline/release-validation');
  const desktop = join(operationDir, 'desktop:finalize-linux-x86_64');
  await mkdir(validation, { recursive: true });
  await mkdir(desktop);
  await writeFile(join(desktop, 'happier.deb'), 'fixture');
  await writeFile(join(validation, 'validate-release.mjs'), `
    import { writeFile } from 'node:fs/promises';
    const { GH_TOKEN, GITHUB_TOKEN, MINISIGN_SECRET_KEY } = process.env;
    await writeFile('seen.json', JSON.stringify({ GH_TOKEN, GITHUB_TOKEN, MINISIGN_SECRET_KEY }));
  `);
  const { execute } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: () => assert.fail('the check uses the finalized package'),
    artifactDir: (id) => join(operationDir, id),
    env: { PATH: process.env.PATH, GH_TOKEN: 'read-only', MINISIGN_SECRET_KEY: 'fixture-secret' },
    trustedRoot: () => assert.fail('the check is untrusted'), secrets: () => assert.fail('the check has no release secrets'),
  });
  await execute({ id: 'desktop:validate' }, { admitted: {
    sourceSha: 'a'.repeat(40), repository: 'happier-dev/happier', environment: 'production',
    versions: { desktop: '1.2.3' }, baseVersions: { desktop: '1.2.3' }, desktopCliVersion: '1.2.3',
  } });
  assert.deepEqual(JSON.parse(await readFile(join(operationDir, 'seen.json'), 'utf8')), { GH_TOKEN: 'read-only' });
});

test('one build process produces independently staged Linux-hosted targets without release secrets', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-build-batch-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const cli = join(candidate, 'scripts/pipeline/release');
  const control = join(operationDir, 'scripts/pipeline/release');
  const callLog = join(candidate, 'build-calls');
  await mkdir(cli, { recursive: true });
  await mkdir(control, { recursive: true });
  await writeFile(join(control, 'build-cli-binaries.mjs'), "throw new Error('CLI builds must run from admitted candidate source');");
  const win = join(operationDir, 'shared:windows-launcher');
  const pty = join(operationDir, 'cli:linux-arm64-pty');
  await mkdir(win);
  await mkdir(pty);
  await writeFile(join(win, 'happier-service-launcher.exe'), 'fixture-launcher');
  await writeFile(join(pty, 'pty.node'), 'fixture-pty');
  await writeFile(join(cli, 'build-cli-binaries.mjs'), `
    import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import assert from 'node:assert/strict';
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    assert.equal(join(root, '.'), process.cwd());
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    assert.equal(await readFile(join(root, 'packages/cli-common/native/windows/bin/windows-x64/happier-service-launcher.exe'), 'utf8'), 'fixture-launcher');
    assert.equal(await readFile(join(root, 'dist/native/node-pty/linux-arm64/pty.node'), 'utf8'), 'fixture-pty');
    const targets = process.argv[process.argv.indexOf('--targets') + 1].split(',');
    await appendFile(join(root, 'build-calls'), JSON.stringify(targets) + '\\n');
    const assets = join(root, 'dist/release-assets/cli');
    await mkdir(assets, { recursive: true });
    for (const target of targets) await writeFile(join(assets, 'happier-v1.2.3-' + target + '.tar.gz'), target);
  `);
  const nodes = RELEASE_NODES.filter((node) => node.target);
  const artifactDir = (id) => join(operationDir, id.replace(/^cli:build-/u, 'build-'));
  const { buildCliTargets } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: async () => candidate, artifactDir,
    env: { ...process.env, MINISIGN_SECRET_KEY: 'fixture-secret' },
    trustedRoot: () => assert.fail('CLI builds are untrusted'),
    secrets: () => assert.fail('CLI builds never read Keychain secrets'),
  });
  const sourceSha = 'a'.repeat(40);
  await buildCliTargets(nodes, { admitted: { sourceSha, repository: 'happier-dev/happier', environment: 'production', versions: { cli: '1.2.3' } } });
  assert.equal(await readFile(callLog, 'utf8'), JSON.stringify(nodes.map(({ target }) => target)) + '\n');
  for (const { id, target } of nodes) {
    assert.equal(await readFile(join(artifactDir(id), `happier-v1.2.3-${target}.tar.gz`), 'utf8'), target);
  }
});

test('concurrent CLI builds stage the first target before starting the second build', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-serialized-builds-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const scripts = join(candidate, 'scripts/pipeline/release');
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, 'build-cli-binaries.mjs'), `
    import { appendFile, mkdir, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    const target = process.argv[process.argv.indexOf('--targets') + 1];
    await appendFile('build-events', 'start ' + target + '\\n');
    const assets = 'dist/release-assets/cli';
    await mkdir(assets, { recursive: true });
    await writeFile(join(assets, 'happier-v1.2.3-' + target + '.tar.gz'), target);
    await appendFile('build-events', 'end ' + target + '\\n');
  `);

  const first = { id: 'cli:build-darwin-arm64', target: 'darwin-arm64' };
  const second = { id: 'cli:build-darwin-x64', target: 'darwin-x64' };
  const artifactDir = (id) => join(operationDir, id.replace('cli:', ''));
  const firstArchive = join(artifactDir(first.id), 'happier-v1.2.3-darwin-arm64.tar.gz');
  const secondArchive = join(artifactDir(second.id), 'happier-v1.2.3-darwin-x64.tar.gz');
  const stagedAtCandidateAccess = [];
  const { buildCliTargets } = createReleaseNodeExecutor({
    controlRoot: operationDir, artifactDir, env: process.env,
    candidateRoot: async () => {
      // Observe the handoff before spawning so child scheduling cannot hide early access.
      stagedAtCandidateAccess.push(existsSync(firstArchive));
      return candidate;
    },
  });
  const options = { admitted: { sourceSha: 'a'.repeat(40), environment: 'production', versions: { cli: '1.2.3' } } };
  await Promise.all([buildCliTargets([first], options), buildCliTargets([second], options)]);

  assert.deepEqual(stagedAtCandidateAccess, [false, true], 'the second build accessed the candidate before the first archive was staged');
  assert.equal(await readFile(join(candidate, 'build-events'), 'utf8'),
    'start darwin-arm64\nend darwin-arm64\nstart darwin-x64\nend darwin-x64\n');
  assert.equal(await readFile(firstArchive, 'utf8'), first.target);
  assert.equal(await readFile(secondArchive, 'utf8'), second.target);
});

test('the HStack build reads the shared launcher and produces an opaque candidate without signing secrets', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-stack-build-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const scripts = join(candidate, 'scripts/pipeline/release');
  const artifactDir = (id) => join(operationDir, id.replace(':', '-'));
  await mkdir(scripts, { recursive: true });
  await mkdir(artifactDir('shared:windows-launcher'));
  await writeFile(join(artifactDir('shared:windows-launcher'), 'happier-service-launcher.exe'), 'shared-launcher');
  await writeFile(join(scripts, 'build-hstack-binaries.mjs'), `
    import assert from 'node:assert/strict';
    import { mkdir, readFile, writeFile } from 'node:fs/promises';
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    const launcher = await readFile('packages/cli-common/native/windows/bin/windows-x64/happier-service-launcher.exe');
    await mkdir('dist/release-assets/stack', { recursive: true });
    const version = process.argv[process.argv.indexOf('--version') + 1];
    await writeFile('dist/release-assets/stack/hstack-v' + version + '-windows-x64.tar.gz', launcher);
  `);
  const { execute } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: async () => candidate, artifactDir,
    env: { ...process.env, MINISIGN_SECRET_KEY: 'secret' },
    secrets: () => assert.fail('an untrusted build cannot read signing credentials'),
  });
  const result = await execute(RELEASE_NODES.find(({ id }) => id === 'stack:build'), { admitted: {
    environment: 'dev', sourceSha: 'a'.repeat(40), versions: { cli: '1.2.3-dev.1', stack: '4.5.6-dev.7' },
  } });
  assert.equal(result.version, '4.5.6-dev.7');
  assert.equal(await readFile(join(artifactDir('stack:build'), 'hstack-v4.5.6-dev.7-windows-x64.tar.gz'), 'utf8'), 'shared-launcher');
});

for (const [profile, expectedWorkspaces, includeUploader] of [
  ['binary', ['packages/cli-common', 'packages/release-runtime'], false],
  ['runtime', ['packages/release-runtime'], false],
  ['web-publish', ['packages/release-runtime'], true],
  ['', ['packages/cli-common', 'packages/release-runtime'], false],
]) test(`the trusted ${profile || 'verification'} install uses only its selected workspaces and skips lifecycle scripts`, async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-isolated-sentry-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const root = join(operationDir, 'control');
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  for (const dir of ['apps/ui', 'packages/release-runtime', 'packages/cli-common', 'scripts/workspaces']) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const file of ['package.json', 'apps/ui/package.json', 'yarn.lock']) {
    await copyFile(join(repoRoot, file), join(root, file));
  }
  for (const name of ['release-runtime', 'cli-common']) {
    const manifest = join('packages', name, 'package.json');
    await copyFile(join(repoRoot, manifest), join(root, manifest));
  }
  await writeFile(join(root, 'scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs'), '');
  // Yarn is the system boundary. Record the install plan and materialize the workspace links Yarn would create.
  await writeFile(join(operationDir, 'yarn'), `#!/usr/bin/env node
const { mkdirSync, readFileSync, symlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
if (args[0] === 'config') process.exit(0);
assert.ok(args.includes('--frozen-lockfile'));
assert.ok(args.includes('--ignore-scripts'));
const isolated = args[args.indexOf('--cwd') + 1];
const manifest = JSON.parse(readFileSync(join(isolated, 'package.json'), 'utf8'));
const modules = join(isolated, 'node_modules', '@happier-dev');
mkdirSync(modules, { recursive: true });
for (const workspace of manifest.workspaces) symlinkSync(join(isolated, workspace), join(modules, workspace.split('/').at(-1)));
writeFileSync(join(process.cwd(), 'install-plan.json'), JSON.stringify(manifest));
`, { mode: 0o755 });
  execFileSync(process.execPath, [join(repoRoot, 'scripts/pipeline/release/install-signing-dependencies.mjs'), ...(profile ? [profile] : [])], {
    cwd: root, env: { ...process.env, RUNNER_TEMP: operationDir, PATH: `${operationDir}:${process.env.PATH}` },
  });
  const expected = JSON.parse(await readFile(join(root, 'apps/ui/package.json'), 'utf8')).dependencies['@sentry/react-native'];
  const plan = JSON.parse(await readFile(join(root, 'install-plan.json'), 'utf8'));
  assert.deepEqual(plan.workspaces.sort(), expectedWorkspaces);
  assert.deepEqual(plan.dependencies ?? {}, includeUploader ? { '@sentry/react-native': expected } : {});
});

test('web publication gives matching source maps only to Sentry and survives an upload failure', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-web-publish-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const control = join(operationDir, 'control');
  const candidateScripts = join(candidate, 'scripts/pipeline/release');
  const controlScripts = join(control, 'scripts/pipeline/release');
  const uploader = join(control, 'apps/ui/node_modules/@sentry/react-native/scripts');
  await Promise.all([join(candidateScripts, 'release-notes'), controlScripts, uploader,
    join(control, 'scripts/pipeline/expo')].map((dir) => mkdir(dir, { recursive: true })));
  await writeFile(join(operationDir, 'corepack'), `#!/bin/sh
test -z "$SENTRY_AUTH_TOKEN" && test -z "$MINISIGN_SECRET_KEY" || exit 1
touch release-notes-parsed
`, { mode: 0o755 });
  await writeFile(join(candidateScripts, 'build-ui-web-bundle.mjs'), `
    import assert from 'node:assert/strict';
    import { createUiWebReleaseArtifacts } from ${JSON.stringify(new URL('./lib/ui-web-bundle.mjs', import.meta.url).href)};
    import { mkdir, writeFile } from 'node:fs/promises';
    assert.equal(process.env.SENTRY_AUTH_TOKEN, undefined);
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    const version = process.argv.at(-1);
    assert.equal(process.env.EXPO_PUBLIC_SENTRY_RELEASE, version);
    const distDir = 'apps/ui/dist';
    await mkdir(distDir, { recursive: true });
    const map = { version: 3, sources: ['candidate.ts'], names: [], mappings: 'AAAA', debugId: '4c7fe6ba-01f4-4af6-9bd6-6b1f5bd57276' };
    const js = 'console.log("candidate");\\n//# sourceMappingURL=candidate.js.map\\n//# debugId=' + map.debugId + '\\n';
    await Promise.all([
      writeFile(distDir + '/candidate.js', js),
      writeFile(distDir + '/candidate.js.map', JSON.stringify(map)),
      writeFile(distDir + '/index.html', '<link rel="manifest" href="/manifest.json"><link rel="apple-touch-icon" href="/apple.png">'),
      writeFile(distDir + '/manifest.json', JSON.stringify({ name: 'Happier', short_name: 'Happier', start_url: '/', scope: '/', display: 'standalone',
        icons: ['192', '512'].map(n => ({ src: '/apple.png', sizes: n + 'x' + n, type: 'image/png', purpose: 'any' })) })),
      writeFile(distDir + '/apple.png', 'icon'),
    ]);
    await createUiWebReleaseArtifacts({ version, distDir, outDir: 'dist/release-assets/ui-web',
      includeSourceMaps: process.argv.includes('--source-maps') });
  `);
  // The host archive adapter in this fixture uses tar. The Sentry helper still
  // resolves and spawns the uploader pinned by the trusted UI workspace.
  await writeFile(join(controlScripts, 'node-archive.mjs'), `
    import { execFileSync } from 'node:child_process';
    import { mkdir } from 'node:fs/promises';
    const [archive, directory] = [process.argv[3], process.argv[5]];
    await mkdir(directory, { recursive: true });
    execFileSync('tar', ['-xzf', archive, '-C', directory]);
  `);
  await copyFile(fileURLToPath(new URL('../expo/sentry-upload-sourcemaps.mjs', import.meta.url)),
    join(control, 'scripts/pipeline/expo/sentry-upload-sourcemaps.mjs'));
  await writeFile(join(control, 'apps/ui/package.json'), '{}');
  await copyFile(fileURLToPath(new URL('../../../apps/ui/appProjectConfig.cjs', import.meta.url)),
    join(control, 'apps/ui/appProjectConfig.cjs'));
  await writeFile(join(uploader, 'expo-upload-sourcemaps.js'), `
    const assert = require('node:assert/strict');
    const { existsSync, readFileSync, writeFileSync } = require('node:fs');
    assert.equal(process.env.SENTRY_AUTH_TOKEN, 'fixture-sentry');
    assert.equal(process.env.SENTRY_ORG, 'happier-devs');
    assert.equal(process.env.SENTRY_PROJECT, 'happier-ui');
    assert.equal(process.env.SENTRY_URL, 'https://sentry.io/');
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    assert.equal(process.env.GH_TOKEN, undefined);
    if (existsSync('../../reject-upload')) process.exit(2);
    const dir = process.argv[2];
    const map = JSON.parse(readFileSync(dir + '/candidate.js.map', 'utf8'));
    const js = readFileSync(dir + '/candidate.js', 'utf8');
    assert.ok(js.includes('sourceMappingURL=candidate.js.map'));
    assert.ok(js.includes('debugId=' + map.debugId));
    writeFileSync('../../uploaded', process.env.SENTRY_RELEASE + ':' + map.debugId);
    console.log('⬆️ Uploading candidate.js bundle and sourcemap...');
    console.log('✅ Uploaded bundles and sourcemaps to Sentry successfully.');
  `);
  await writeFile(join(controlScripts, 'publish-ui-web.mjs'), `
    import assert from 'node:assert/strict';
    import { execFileSync } from 'node:child_process';
    import { readdirSync } from 'node:fs';
    const version = process.argv[process.argv.indexOf('--version') + 1];
    const stem = 'happier-ui-web-v' + version + '-web-any';
    const dir = 'dist/release-assets/ui-web';
    const archive = dir + '/' + stem + '.tar.gz';
    assert.deepEqual(readdirSync(dir), [stem + '.tar.gz']);
    const contents = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    assert.ok(!contents.includes('.map'));
    const bundle = execFileSync('tar', ['-xOzf', archive, stem + '/candidate.js'], { encoding: 'utf8' });
    assert.ok(bundle.includes('debugId=4c7fe6ba-01f4-4af6-9bd6-6b1f5bd57276'));
    assert.ok(!bundle.includes('sourceMappingURL'));
    assert.ok(process.argv.includes('--prepared-artifacts'));
    assert.equal(process.argv[process.argv.indexOf('--phase') + 1], 'publish-immutable');
  `);

  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}`, SENTRY_AUTH_TOKEN: 'fixture-sentry',
    MINISIGN_SECRET_KEY: 'fixture-signing', GH_TOKEN: 'fixture-github' };
  const { execute } = createReleaseNodeExecutor({
    controlRoot: control, candidateRoot: async () => candidate, trustedRoot: async () => control, env,
    secrets: async () => ({ env, secretValues: [] }), artifactDir: (id) => join(operationDir, id.replace(':', '-')),
  });
  const admitted = { environment: 'dev', sourceSha: 'a'.repeat(40),
    versions: { 'ui-web': '1.2.3-dev.4' }, baseVersions: { 'ui-web': '1.2.3' } };

  await execute(RELEASE_NODES.find(({ id }) => id === 'ui-web:build'), { admitted });
  const result = await execute(RELEASE_NODES.find(({ id }) => id === 'ui-web:publish'), { admitted });
  assert.equal(result.tag, 'ui-web-v1.2.3-dev.4');
  assert.equal(await readFile(join(control, 'uploaded'), 'utf8'), '1.2.3-dev.4:4c7fe6ba-01f4-4af6-9bd6-6b1f5bd57276');
  await writeFile(join(control, 'reject-upload'), '');
  assert.equal((await execute(RELEASE_NODES.find(({ id }) => id === 'ui-web:publish'), { admitted })).tag, result.tag);
});

test('the server candidate rejects mismatched authorized server and relay versions before building', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-server-source-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  await Promise.all(['apps/server', 'packages/relay-server', 'scripts/pipeline/release'].map((dir) =>
    mkdir(join(operationDir, dir), { recursive: true })));
  await writeFile(join(operationDir, 'scripts/pipeline/release/publish-server-runtime.mjs'),
    "throw new Error('an invalid candidate reached the build process');");
  await writeFile(join(operationDir, 'apps/server/package.json'), '{"version":"1.2.3"}');
  await writeFile(join(operationDir, 'packages/relay-server/package.json'), '{"version":"1.2.4"}');
  const { execute } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: async () => operationDir, env: process.env,
    artifactDir: () => join(operationDir, 'artifacts'),
  });
  const admitted = { environment: 'dev', sourceSha: 'a'.repeat(40),
    versions: { server: '1.2.3-dev.1' }, baseVersions: { server: '1.2.3' } };

  await assert.rejects(execute(RELEASE_NODES.find(({ id }) => id === 'server:build'), { admitted }),
    /Authorized server and relay versions must match/u);
});

test('server rolling promotion retries only exit 75, with a second hosted attempt marked final', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-server-retry-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const scripts = join(operationDir, 'scripts/pipeline/release');
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, 'publish-server-runtime.mjs'), `
    import { appendFile, readFile } from 'node:fs/promises';
    const calls = await readFile('calls', 'utf8').catch(() => '');
    await appendFile('calls', 'attempt\\n');
    if (!calls || process.env.KEEP_FAILING) process.exit(Number(process.env.FAILURE));
  `);
  const node = RELEASE_NODES.find(({ id }) => id === 'server:promote');
  const env = { ...process.env, FAILURE: '75' };
  const { execute } = createReleaseNodeExecutor({
    controlRoot: operationDir, trustedRoot: async () => operationDir,
    artifactDir: () => operationDir, env, secrets: async () => ({ env, secretValues: [] }),
  });
  const admitted = { environment: 'dev', sourceSha: 'a'.repeat(40),
    versions: { server: '1.2.3-dev.2' }, baseVersions: { server: '1.2.3' } };

  const local = await execute(node, { admitted });
  assert.equal(local.tag, 'server-v1.2.3-dev.2');
  assert.equal(await readFile(join(operationDir, 'calls'), 'utf8'), 'attempt\nattempt\n');

  env.KEEP_FAILING = 'true';
  const hosted = await execute(node, { admitted: { ...admitted, entry: 'node' } });
  assert.equal(hosted.retryFreshRunner, true);
  await assert.rejects(execute(node, { admitted: { ...admitted, entry: 'node', serverPromotionRetry: true } }), { exitCode: 75 });

  env.FAILURE = '1';
  await assert.rejects(execute(node, { admitted }), { exitCode: 1 });
  assert.equal(await readFile(join(operationDir, 'calls'), 'utf8'), 'attempt\n'.repeat(5));
});
