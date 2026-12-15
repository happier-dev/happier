import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync, readdirSync, existsSync, copyFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Yarn Classic's --focus installs sibling workspaces from the registry. Keep the
// private signing workspace closure local and install it against the original
// frozen yarn.lock, with the original resolutions and no application workspaces.
const root = process.cwd();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const workspace = readJson('package.json');
const sentryUploader = '@sentry/react-native';
const uiDependencies = readJson('apps/ui/package.json').dependencies;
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
include('@happier-dev/release-runtime');
include('@happier-dev/cli-common');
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
  dependencies: { [sentryUploader]: uiDependencies[sentryUploader] },
  devDependencies: Object.fromEntries(['typescript', '@typescript/native'].map(name => [name, workspace.devDependencies[name]])),
}));
copyFileSync(path.join(root, 'yarn.lock'), path.join(prefix, 'yarn.lock'));
execFileSync('yarn', ['install', '--cwd', prefix, '--frozen-lockfile', '--ignore-scripts', '--ignore-engines', '--non-interactive'], { stdio: 'inherit' });
symlinkSync(path.join(prefix, 'node_modules'), path.join(root, 'node_modules'), 'dir');
for (const [name, { dir }] of selected) {
  const target = path.join(prefix, 'node_modules', name);
  unlinkSync(target); // Replace only Yarn's temporary workspace link with its real trusted source.
  symlinkSync(dir, target, 'dir');
  const nested = path.join(prefix, 'packages', path.basename(dir), 'node_modules');
  if (existsSync(nested)) symlinkSync(nested, path.join(dir, 'node_modules'), 'dir');
}
execFileSync(process.execPath, ['scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs', '@happier-dev/cli-common'], { stdio: 'inherit' });
