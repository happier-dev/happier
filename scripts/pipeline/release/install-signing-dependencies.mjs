import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync, readdirSync, existsSync, copyFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function signingDependencyProfile(nodeId) {
  switch (nodeId) {
    case 'ui-web:publish':
      return 'web-publish';
    case 'ui-web:verify':
    case 'ui-web:promote':
    case 'desktop:promote':
    case 'mobile:publish-apk':
    case 'stack:sign-darwin':
    case 'server:sign-darwin':
      return 'runtime';
    case 'cli:sign-darwin':
    case 'cli:publish':
    case 'cli:verify':
    case 'cli:promote':
    case 'stack:publish':
    case 'stack:verify':
    case 'stack:promote':
    case 'server:publish':
    case 'server:verify':
    case 'server:promote':
      return 'binary';
    default:
      return undefined;
  }
}

function installSigningDependencies(profile) {
  if (!['binary', 'runtime', 'web-publish'].includes(profile)) {
    throw new Error(`[release] unknown signing dependency profile: ${profile}`);
  }
  // Yarn Classic's --focus installs sibling workspaces from the registry. Keep the
  // private signing workspace closure local and install it against the original
  // frozen yarn.lock, with the original resolutions and no application workspaces.
  const root = process.cwd();
  const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const workspace = readJson('package.json');
  const sentryUploader = '@sentry/react-native';
  const packages = new Map(readdirSync('packages').filter(name => existsSync(`packages/${name}/package.json`)).map(name => {
    const dir = path.join(root, 'packages', name);
    return [readJson(path.join(dir, 'package.json')).name, dir];
  }));
  const selected = new Map();
  function include(name) {
    if (selected.has(name)) return;
    const dir = packages.get(name);
    const manifest = readJson(path.join(dir, 'package.json'));
    selected.set(name, { dir, manifest });
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      if (packages.has(dependency)) include(dependency);
    }
  }
  const buildWorkspace = profile === 'binary' ? '@happier-dev/cli-common' : '@happier-dev/release-runtime';
  include(buildWorkspace);
  const prefix = mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'signing-dependencies-'));
  const workspacePaths = [];
  for (const { dir, manifest } of selected.values()) {
    const relative = path.join('packages', path.basename(dir));
    const target = path.join(prefix, relative);
    mkdirSync(target, { recursive: true });
    workspacePaths.push(relative);
    writeFileSync(path.join(target, 'package.json'), JSON.stringify({
      name: manifest.name, version: manifest.version, private: true,
      dependencies: manifest.dependencies,
      devDependencies: Object.fromEntries(Object.entries(manifest.devDependencies || {}).filter(([name]) => name.startsWith('@types/'))),
    }));
  }
  writeFileSync(path.join(prefix, 'package.json'), JSON.stringify({
    private: true, workspaces: workspacePaths, resolutions: workspace.resolutions,
    dependencies: profile === 'web-publish'
      ? { [sentryUploader]: readJson('apps/ui/package.json').dependencies[sentryUploader] }
      : {},
    devDependencies: Object.fromEntries(['typescript', '@typescript/native'].map(name => [name, workspace.devDependencies[name]])),
  }));
  copyFileSync(path.join(root, 'yarn.lock'), path.join(prefix, 'yarn.lock'));
  execFileSync('bash', [fileURLToPath(new URL('../../ci/yarn-install-with-retry.sh', import.meta.url)), '--cwd', prefix, '--frozen-lockfile', '--ignore-scripts', '--ignore-engines', '--non-interactive'], { stdio: 'inherit' });
  symlinkSync(path.join(prefix, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  for (const [name, { dir }] of selected) {
    const target = path.join(prefix, 'node_modules', name);
    unlinkSync(target); // Replace only Yarn's temporary workspace link with its real trusted source.
    symlinkSync(dir, target, 'dir');
    const nested = path.join(prefix, 'packages', path.basename(dir), 'node_modules');
    if (existsSync(nested)) symlinkSync(nested, path.join(dir, 'node_modules'), 'dir');
  }
  execFileSync(process.execPath, ['scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs', buildWorkspace], { stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installSigningDependencies(process.argv[2] ?? 'binary');
}
