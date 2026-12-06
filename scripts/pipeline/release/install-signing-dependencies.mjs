import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Signing uses release-runtime and the canonical archive smoke verifier's cli-common
// closure. Install that closure in isolation, never the application monorepo.
const root = process.cwd();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const workspace = readJson('package.json');
const packages = new Map(readdirSync('packages').filter(name => existsSync(`packages/${name}/package.json`)).map(name => {
  const dir = path.join(root, 'packages', name);
  return [readJson(path.join(dir, 'package.json')).name, dir];
}));
const selected = new Map();
const dependencies = {};
function include(name) {
  if (selected.has(name)) return;
  const dir = packages.get(name);
  selected.set(name, dir);
  const manifest = readJson(path.join(dir, 'package.json'));
  for (const [dependency, version] of Object.entries(manifest.dependencies || {})) {
    if (packages.has(dependency)) include(dependency);
    else dependencies[dependency] = version;
  }
  for (const [dependency, version] of Object.entries(manifest.devDependencies || {})) {
    if (dependency.startsWith('@types/') || dependency === 'esbuild') dependencies[dependency] = version;
  }
}
include('@happier-dev/release-runtime');
include('@happier-dev/cli-common');
// cli-common's semver API uses the CLI host's ambient type dependency.
dependencies['@types/semver'] = readJson('apps/cli/package.json').devDependencies['@types/semver'];
dependencies.typescript = workspace.devDependencies.typescript;
dependencies['@typescript/native'] = workspace.devDependencies['@typescript/native'];
// Keep compiler typings at the version already selected for this tool.
const lock = readFileSync(existsSync('pnpm-lock.yaml') ? 'pnpm-lock.yaml' : 'yarn.lock', 'utf8');
const nodeTypes = existsSync('pnpm-lock.yaml')
  ? /'@types\/node':\n\s+specifier: [^\n]+\n\s+version: ([\d.]+)/.exec(lock.slice(lock.indexOf('  packages/release-runtime:')))
  : /"@types\/node@[^\n]*>=20[^\n]*\n\s+version "([\d.]+)"/.exec(lock);
if (!nodeTypes) throw new Error('Signing compiler Node typings missing from dependency lock');
dependencies['@types/node'] = nodeTypes[1];
const prefix = mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), 'signing-dependencies-'));
writeFileSync(path.join(prefix, 'package.json'), JSON.stringify({ private: true, dependencies }));
execFileSync('npm', ['install', '--prefix', prefix, '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund'], { stdio: 'inherit' });
symlinkSync(path.join(prefix, 'node_modules'), path.join(root, 'node_modules'), 'dir');
for (const [name, dir] of selected) {
  const target = path.join(prefix, 'node_modules', name);
  mkdirSync(path.dirname(target), { recursive: true });
  symlinkSync(dir, target, 'dir');
}
if (existsSync('packages/protocol/scripts/generate-embedded-feature-policies.mjs')) {
  execFileSync(process.execPath, ['packages/protocol/scripts/generate-embedded-feature-policies.mjs'], { stdio: 'inherit' });
}
const { ensureWorkspacePackagesBuiltByName } = await import('../../workspaces/ensureWorkspacePackagesBuilt.mjs');
await ensureWorkspacePackagesBuiltByName(root, ['@happier-dev/cli-common']);
