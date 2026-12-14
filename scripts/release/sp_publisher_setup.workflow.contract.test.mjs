import assert from 'node:assert/strict';
import { builtinModules, createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const YAML = require('yaml');
const ts = require('typescript');
const root = fileURLToPath(new URL('../../', import.meta.url));
const pnpm = JSON.parse(readFileSync(join(root, 'package.json'))).packageManager.startsWith('pnpm@');
const workflow = name => YAML.parse(readFileSync(join(root, '.github/workflows', name), 'utf8'));
const binaryPublishers = ['hstack-binaries', 'server-runtime', ...(pnpm ? ['runner-binaries'] : [])];
const publishers = [...binaryPublishers, 'ui-web'];
const promotionJobs = publishers.map(name => [`publish-${name}.yml`, 'promote_existing']);
if (pnpm) promotionJobs.push(['build-tauri.yml', 'promote_stable_feed']);
else promotionJobs.push(['publish-server-runtime.yml', 'promote_existing_fresh_runner_retry']);

function evaluate(expression, inputs = {}, needs = {}) {
  const github = { repository: 'happier-dev/happier', ref: 'refs/heads/main', event_name: 'workflow_dispatch', actor: 'maintainer', triggering_actor: 'maintainer', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/main' };
  return Function('inputs', 'needs', 'github', 'cancelled', 'contains', 'fromJSON', 'format', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(inputs, needs, github, () => false, (a, b) => a.includes(b), JSON.parse, (s, ...values) => s.replace(/\{(\d+)\}/g, (_, i) => values[i]));
}

test('npm launcher admission and its consumer preserve server-only releases', () => {
  const jobs = workflow('release-npm.yml').jobs;
  const admitted = { release_actor_guard: { result: 'success' }, trusted_ref_guard: { result: 'success' } };
  for (const [publish_cli, publish_stack] of [[false, false], [true, false], [false, true], [true, true]]) {
    const inputs = { publish_cli, publish_stack, launcher_run: '' };
    assert.equal(Boolean(evaluate(jobs.build_windows_service_launcher.if, inputs, admitted)), publish_cli || publish_stack);
    for (const result of ['success', 'skipped', 'failure', 'cancelled']) {
      assert.equal(Boolean(evaluate(jobs.release.if, inputs, { ...admitted, build_windows_service_launcher: { result } })), result === 'success' || (result === 'skipped' && !publish_cli && !publish_stack), `cli=${publish_cli} stack=${publish_stack} launcher=${result}`);
    }
  }
});

test('npm channels serialize their own tag writers across control refs', () => {
  const group = workflow('release-npm.yml').concurrency.group;
  const render = (channel, ref) => group.replace(/\$\{\{\s*([^}]+)\s*\}\}/g, (_, expression) => Function('inputs', 'github', `return (${expression});`)({ channel }, { repository: 'happier-dev/happier', ref }));
  assert.equal(render('production', 'refs/heads/main'), render('production', 'refs/heads/dev'));
  assert.notEqual(render('production', 'refs/heads/main'), render('dev', 'refs/heads/main'));
});

test('npm runners retain Ubuntu 22 only for the existing Sapling job path', () => {
  for (const [id, job] of Object.entries(workflow('release-npm.yml').jobs)) {
    if (job['runs-on'] === 'windows-2022') continue;
    for (const publish_cli of [false, true]) for (const run_tests of [false, true]) {
      const needsSapling = job.steps?.some(step => String(step.run).includes('install_sapling_ubuntu22.sh')) && publish_cli && run_tests;
      const runner = String(job['runs-on']).startsWith('${{') ? evaluate(job['runs-on'], { publish_cli, run_tests }) : job['runs-on'];
      assert.equal(runner, needsSapling ? 'ubuntu-22.04' : 'ubuntu-24.04', `${id}: cli=${publish_cli} tests=${run_tests}`);
    }
  }
});

test('inert publisher candidates need only their exact tree', () => {
  for (const name of publishers) {
    const step = workflow(`publish-${name}.yml`).jobs.prepare.steps.find(step => ['.candidate-source', 'authorized-source'].includes(step.with?.path));
    assert.ok(step, name);
    assert.equal(step.with['fetch-depth'], 1, name);
    assert.equal(step.with['persist-credentials'], false, name);
  }
});

test('Docker calls retain the shared channel lock and separate same-source transports', () => {
  const jobs = workflow('publish-docker.yml');
  assert.equal(jobs.concurrency.group, 'publish-docker-${{ github.repository }}-${{ inputs.channel }}');
  assert.equal(jobs.concurrency['cancel-in-progress'], false);
  const upload = jobs.jobs.prepare_candidate.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  const download = jobs.jobs.publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  const name = step => step.with.name.replace(/\$\{\{[^}]*source_sha\s*\}\}/, 'EXACT_SHA');
  assert.equal(name(upload), name(download));
  for (const input of ['channel', 'hosted_services', 'build_relay', 'build_dev_box', 'build_iroh_relay', 'build_sqlite_helper', ...(pnpm ? ['build_voice_bridge'] : [])]) assert.ok(upload.with.name.includes(`inputs.${input}`), input);
});

test('promotion jobs install the signing closure through the existing action', () => {
  for (const [file, id] of promotionJobs) {
    const job = workflow(file).jobs[id];
    assert.ok(job.steps.some(step => step.uses === './.github/actions/install-signing-dependencies'), `${file}/${id}`);
    assert.ok(!job.steps.some(step => /install-(?:yarn|pnpm)-dependencies/.test(step.uses ?? '')), `${file}/${id}`);
    if (pnpm) {
      for (const step of job.steps.filter(step => /node scripts\/pipeline\/(?:release\/publish-|github\/promote-rolling)/.test(step.run ?? ''))) {
        assert.fail(`${file}/${id}/${step.name} must use the authored-source release runtime after the isolated install`);
      }
    }
  }
});

test('resume-only publisher tooling uses the same signing closure', { skip: !pnpm }, () => {
  for (const name of publishers) {
    const steps = workflow(`publish-${name}.yml`).jobs.prepare.steps;
    assert.ok(steps.some(step => step.uses === './.github/actions/install-signing-dependencies' && step.if?.includes("inputs.resume_version != ''")), name);
    const verify = steps.find(step => step.name?.startsWith('Verify resumed immutable'));
    assert.match(verify.run, /node --conditions=happier-source --import \.\/packages\/cli-common\/registerSourceRuntime\.mjs scripts\/pipeline\/release\/verify-release-candidate-identity\.mjs/);
  }
});

// Cover transitive local imports and the actual subprocess entry points used by
// promote-rolling. Build and contract-test branches are not reached in this phase.
test('promotion and resume imports remain within the installed signing workspace closure', t => {
  const generatedDir = mkdtempSync(join(tmpdir(), 'publisher-signing-closure-'));
  t.after(() => rmSync(generatedDir, { recursive: true, force: true }));
  const policyFile = join(generatedDir, 'embeddedFeaturePolicies.generated.ts');
  // The Yarn signing installer builds Protocol, including this generated module.
  // Generate into the test fixture so a fresh source checkout is also testable.
  execFileSync(process.execPath, [join(root, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs'), '--out', policyFile]);
  const packages = new Map(readdirSync(join(root, 'packages')).filter(name => existsSync(join(root, 'packages', name, 'package.json'))).map(name => {
    const dir = join(root, 'packages', name);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json')));
    return [manifest.name, { dir, manifest }];
  }));
  const allowed = new Set(['typescript', '@typescript/native']);
  const selected = new Set();
  const include = name => {
    if (selected.has(name)) return;
    selected.add(name);
    allowed.add(name);
    const manifest = packages.get(name).manifest;
    for (const dependency of Object.keys({ ...manifest.dependencies, ...(pnpm ? manifest.devDependencies : {}) })) {
      allowed.add(dependency);
      if (packages.has(dependency)) include(dependency);
    }
  };
  include('@happier-dev/cli-common');
  include('@happier-dev/release-runtime');
  const seen = new Set();
  const missing = new Set();
  const findFile = path => [path, path.replace(/\.js$/, '.ts'), path.replace('/dist/', '/src/').replace(/\.js$/, '.ts'), path + '.ts', path + '.mjs', join(path, 'index.ts')].find(path => existsSync(path) && statSync(path).isFile());
  const pickExport = entry => typeof entry === 'string' ? entry : entry && (entry['happier-source'] ? pickExport(entry['happier-source']) : pickExport(entry.import ?? entry.default));
  const visit = file => {
    assert.ok(file, 'every imported local module must resolve');
    if (file.endsWith('.json') || seen.has(file)) return;
    seen.add(file);
    const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const imports = [];
    const walk = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.importClause?.isTypeOnly && !node.isTypeOnly) imports.push(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && (/(?:require|resolve)$/.test(node.expression.getText(ast)) || node.expression.kind === ts.SyntaxKind.ImportKeyword)) imports.push(node.arguments[0].text);
      ts.forEachChild(node, walk);
    };
    walk(ast);
    for (const specifier of imports) {
      if (specifier.startsWith('node:') || builtinModules.includes(specifier)) continue;
      if (specifier.startsWith('.')) {
        const absolute = resolve(dirname(file), specifier);
        const target = absolute === join(root, 'packages/protocol/src/features/embeddedFeaturePolicies.generated.js') ? policyFile : findFile(absolute);
        assert.ok(target, `${specifier} imported by ${file.slice(root.length)} must resolve`);
        visit(target);
        continue;
      }
      const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
      if (!allowed.has(name)) missing.add(`${name} imported by ${file.slice(root.length)}`);
      const workspace = packages.get(name);
      if (workspace) {
        const key = specifier === name ? '.' : '.' + specifier.slice(name.length);
        const wildcard = Object.entries(workspace.manifest.exports ?? {}).find(([pattern]) => pattern.includes('*') && key.startsWith(pattern.split('*')[0]) && key.endsWith(pattern.split('*')[1]));
        const exported = workspace.manifest.exports?.[key] ?? wildcard?.[1] ?? (key === '.' ? workspace.manifest.main : undefined);
        const substitution = wildcard ? key.slice(wildcard[0].split('*')[0].length, wildcard[0].split('*')[1].length ? -wildcard[0].split('*')[1].length : undefined) : '';
        const target = pickExport(exported)?.replace('*', substitution);
        assert.ok(target, `${specifier} must expose its imported subpath`);
        visit(findFile(resolve(workspace.dir, target)));
      }
    }
  };
  for (const name of publishers) visit(join(root, `scripts/pipeline/release/publish-${name}.mjs`));
  for (const name of ['scripts/pipeline/github/promote-rolling-release.mjs', 'scripts/pipeline/release/verify-artifacts.mjs', 'scripts/pipeline/release/sync-installers.mjs', ...(pnpm ? ['scripts/pipeline/release/verify-release-candidate-identity.mjs', 'packages/cli-common/registerSourceRuntime.mjs', 'apps/stack/bin/localToolingPackagePin.mjs'] : [])]) visit(join(root, name));
  assert.deepEqual([...missing], []);
});
