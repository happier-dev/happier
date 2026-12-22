// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { STALL_CPU_SAMPLE_MS, STALL_CPU_WINDOW_MS } from '../../apps/stack/scripts/utils/proc/admission_stall_policy.mjs';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { promisify } from 'node:util';
import { runCommitGate } from './commitGate.mjs';
import { publicationRenderScope, renderRegisteredProductOutputs, checkCommitBundledPluginManifestFreshness, commitTreeEntryLoads, regenerateCommitOutputs, selectCommitTreeEntryGraphs } from './commitTreeEntryLoads.mjs';

// A miniature shared checkout: this repository's HEAD objects (alternates, no copy), a full working
// tree of HEAD with the installation mounted the way captured trees mount it, and uncommitted edits
// on top. Entry loads of that working tree are what the gate used to judge.
// The repository that owns the installation (through apps/, so a scratch copy of this file resolves it too).
const real = path.dirname(fs.realpathSync(fileURLToPath(new URL('../../apps', import.meta.url))));
const ENTRY = 'packages/protocol/src/actions/specs/projectServicePlacement.ts';
const PRODUCER = 'packages/protocol/src/actions/specs/projectWorkersActionIdsV1.ts';
const BROKEN = 'packages/protocol/src/machines/managed/credentialDeliveryV1.ts';

const archiveFixturePath = 'apps/cli/tools/archives/tool.tar.gz';
const secondArchiveFixturePath = 'apps/cli/tools/archives/other.tar.gz';
const cliToolMetadata = {
  'apps/cli/tools/archives/checksums.sha256': 'checksums',
  'apps/cli/tools/archives/tool-LICENSE': 'release license',
  'apps/cli/tools/licenses/tool.txt': 'source license',
};

function cliToolFiles() {
  const archive = execFileSync('tar', ['-czf', '-', '-C', real, 'scripts/workspaces/bundledPluginPublicationFailure.mjs']);
  return { ...cliToolMetadata, [archiveFixturePath]: archive, [secondArchiveFixturePath]: archive };
}

function checkCapturedCliTools(explicitArchive = false) {
  return `
    import { existsSync as captured, readFileSync as readCaptured } from 'node:fs';
    if (captured(${JSON.stringify(secondArchiveFixturePath)})) throw new Error('copied release archives into a source render');
    if (captured(${JSON.stringify(archiveFixturePath)}) !== (${explicitArchive})) {
      throw new Error('unexpected capture of the requested release archive');
    }
    for (const [path, content] of ${JSON.stringify(Object.entries(cliToolMetadata))}) {
      if (readCaptured(path, 'utf8') !== content) throw new Error('lost CLI tool metadata: ' + path);
    }
  `;
}

test('commit gate catches a missing Prisma runtime binding inside an uncalled request handler', async t => {
  const c = await sharedCheckout(t);
  const path = 'apps/server/sources/flavors/light/main.ts';
  const broken = c.packet({ [path]: c.read(path) + '\nexport function gateQuery() { return prismaRuntime.empty; }\n' });
  const result = await runCommitGate({ repo: c.dir, phase: 'post-commit', base: c.head, tree: broken });
  assert.equal(result.verdict, 'refused');
  assert.match(result.findings.join('\n'), /prismaRuntime.*storage\/prisma/u);

  const external = c.packet({ [path]: c.git(['show', `${c.head}:${path}`])
    + '\nimport { Prisma as ClientPrisma } from "@prisma/client";\nexport function gateWrongOwner() { return ClientPrisma.empty; }\n' });
  const wrongOwner = await runCommitGate({ repo: c.dir, phase: 'post-commit', base: c.head, tree: external });
  assert.equal(wrongOwner.verdict, 'refused');
  assert.match(wrongOwner.findings.join('\n'), /ClientPrisma.*storage\/prisma/u);

  const canonical = c.packet({ [path]: c.git(['show', `${c.head}:${path}`])
    + '\nimport { getActivePrismaRuntime } from "@/storage/db";\nexport function gateGoodOwner() { return getActivePrismaRuntime().empty; }\n' });
  assert.equal((await runCommitGate({ repo: c.dir, phase: 'post-commit', base: c.head, tree: canonical })).verdict, 'pass');
});

test('post-commit verification catches a changed bundled manifest input with the old generated asset', async t => {
  const c = await sharedCheckout(t);
  // The generator imports apps/cli workspace dependencies no plugin declares (transfers, 12-03).
  const base = c.head;
  const input = 'packages/plugins/machine-railway/src/manifest.ts';
  const source = c.read(input);
  const edited = source.replace("displayName: 'Railway Machines'", "displayName: 'Railway gate fixture'");
  assert.notEqual(source, edited);
  const tree = c.packet({ [input]: edited }, base);
  c.write(input, source); // A clean working file cannot mask stale bytes in the packet.
  const result = await runCommitGate({ repo: c.dir, phase: 'post-commit', base, tree });
  assert.equal(result.verdict, 'refused', JSON.stringify(result));
  assert.equal(result.check, 'bundled plugin manifest freshness');
  assert.match(result.findings.join('\n'), /assets\/bundled-plugin-manifests\/machine-railway\.json/u);

  // The scoped check passes an unchanged projection even if a different plugin's
  // published asset is already broken in the base.
  const unrelated = 'apps/cli/assets/bundled-plugin-manifests/deploy-cloudflare.json';
  const dirtyBase = c.packet({ [unrelated]: 'fixture stale unrelated asset\n' }, base);
  const sameManifest = c.packet({ [input]: `${source}\n// A source-only comment.\n` }, dirtyBase);
  // Exercise the post-commit freshness owner directly for clean projections.
  // The temporary repository has no compiler workers. The bundled plugin
  // compilation contract is covered in checkCommitTypeCoherence.test.mjs.
  const { checkRollingGeneratedFreshness } = await import('./commitTreeEntryLoads.mjs');
  assert.equal(await checkRollingGeneratedFreshness({
    repo: c.dir, base: dirtyBase, tree: sameManifest, paths: [input], env: process.env,
  }), undefined);

  // Claude's daemon projection loads apps/cli modules whose own workspace dependencies no plugin declares.
  const claude = 'packages/plugins/claude/src/manifest.ts';
  const daemonProjection = c.packet({ [claude]: `${c.git(['show', `${c.head}:${claude}`])}\n// A source-only comment.\n` });
  assert.equal(await checkRollingGeneratedFreshness({
    repo: c.dir, base: c.head, tree: daemonProjection, paths: [claude], env: process.env,
  }), undefined);
});

test('rolling freshness checks prepare the exact candidate once for both generators', async t => {
  const manifest = 'packages/plugins/machine-railway/src/manifest.ts';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/machine-railway.json';
  const website = 'apps/website/scripts/generate-actions-catalog.mjs';
  const workflow = 'apps/website/scripts/generate-workflow-starters.mjs';
  const workflowMap = 'apps/website/src/r11/generated/workflow-starter-maps.js';
  const observations = fs.mkdtempSync(path.join(os.tmpdir(), 'rolling-freshness-observations-'));
  t.after(() => fs.rmSync(observations, { recursive: true, force: true }));
  const log = path.join(observations, 'preparations');
  const { repo, tree: base, write } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@happier-dev/cli"}',
    'apps/website/package.json': '{"name":"@happier-dev/website"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/plugins/machine-railway/package.json': '{"name":"@happier-dev/plugins-machine-railway"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': `
      import { appendFileSync } from 'node:fs';
      export async function writeEmbeddedFeaturePolicies({ repoRoot }) {
        appendFileSync(${JSON.stringify(log)}, repoRoot + '\\n');
        return { changed: false };
      }
    `,
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    [manifest]: 'export {};',
    [asset]: 'original',
    [website]: 'export {};',
    [workflow]: `
      import { readFileSync } from 'node:fs';
      if (readFileSync(${JSON.stringify(workflowMap)}, 'utf8') !== 'current') {
        throw new Error('workflow-starter-maps.js is stale: re-run the generator.');
      }
    `,
    [workflowMap]: 'current',
  }, { initialBranch: 'fixture' });
  write(manifest, 'export const updated = true;');
  write('apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', `
    ${checkCapturedCliTools()}
    class BundledManifestDriftError extends Error {
      name = 'BundledManifestDriftError';
    }
    throw new BundledManifestDriftError('generated manifest is stale: ${asset}');
  `);
  write(website, "throw new Error('Stale generated website data: fixture.js. Run `pnpm run generate:actions`.');");
  write(asset, 'stale');
  write(workflowMap, 'stale');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', manifest, asset, website, workflowMap, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts');
  const tree = git('write-tree');
  const result = await runCommitGate({ repo, base, tree, phase: 'post-commit' });
  assert.equal(result.check, 'bundled plugin manifest freshness', JSON.stringify(result));
  assert.deepEqual(result.findings, [`generated manifest is stale: ${asset}`, workflowMap, 'apps/website/fixture.js']);
  const preparations = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(preparations.length, 1, preparations.join('\n'));
});

test('a bundled plugin validation failure is a post-commit refusal and loader failures remain incomplete', async t => {
  const writer = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
  const input = 'packages/plugins/machine-railway/src/manifest.ts';
  const { repo, tree: base, write } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@happier-dev/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/machine-railway/package.json': '{"name":"@happier-dev/plugins-machine-railway"}',
    [input]: 'export {};',
    [writer]: 'export {};',
  });
  const candidate = source => {
    write(writer, source);
    execFileSync('git', ['add', '--', writer], { cwd: repo });
    return execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  };
  const diagnostic = '@happier-dev/plugins-machine-railway: invalid registry source';
  const message = 'Bundled plugin package validation failed:\n- ' + diagnostic;
  const judged = candidate(`${checkCapturedCliTools()}\nthrow new Error(${JSON.stringify(message)});`);
  assert.deepEqual(await checkCommitBundledPluginManifestFreshness({
    repo, tree: judged, paths: [input], env: process.env,
  }), [message]);
  const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
  const judge = promisify(execFile);
  await assert.rejects(judge(process.execPath, [gate, '--post-commit', '--base=' + base, '--tree=' + judged], { cwd: repo }),
    error => error.code === 10 && error.stderr.includes(diagnostic));

  const unavailable = candidate("throw new Error('fixture loader failed to start');");
  await assert.rejects(judge(process.execPath, [gate, '--post-commit', '--base=' + base, '--tree=' + unavailable], { cwd: repo }),
    error => error.code === 75 && error.stderr.includes('fixture loader failed to start'));
});

test('a Protocol-only declaration change checks its bundled manifest at the candidate tree', async t => {
  const declaration = 'packages/protocol/src/plugins/webhooks/deliveryV1.ts';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/channel-telegram.json';
  const { repo, write } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/plugins/channel-telegram/package.json': '{"name":"@happier-dev/plugins-channel-telegram","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'packages/plugins/channel-telegram/src/manifest.ts': 'export {};',
    'packages/plugins/standalone/package.json': '{"name":"@happier-dev/plugins-standalone","happier":{"bundled":false}}',
    [declaration]: 'legacy',
    [asset]: 'legacy',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { readFileSync } from 'node:fs';
      const selected = process.argv.flatMap((arg, index) => arg === '--workspace' ? [process.argv[index + 1]] : []);
      if (selected.includes('plugins-standalone')) throw new Error('an independently published plugin was selected');
      if (selected.includes('plugins-channel-telegram') &&
        readFileSync(${JSON.stringify(declaration)}, 'utf8') !== readFileSync(${JSON.stringify(asset)}, 'utf8')) {
        class BundledManifestDriftError extends Error {
          name = 'BundledManifestDriftError';
        }
        throw new BundledManifestDriftError(${JSON.stringify(asset)});
      }
    `,
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  write(declaration, 'standard_webhooks_v1');
  git('add', '--', declaration);
  git('commit', '-qm', 'Protocol-only change');
  const stale = git('rev-parse', 'HEAD');
  const judge = (tree, paths) => checkCommitBundledPluginManifestFreshness({ repo, tree, paths, env: process.env });
  assert.deepEqual(await judge(stale, [declaration]), [asset]);
  write(asset, 'standard_webhooks_v1');
  git('add', '--', asset);
  git('commit', '-qm', 'refresh manifest');
  assert.deepEqual(await judge(git('rev-parse', 'HEAD'), [declaration, asset]), []);
});

function manifestParityFixture(t) {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-manifest-probes-'));
  t.after(() => fs.rmSync(probeDir, { recursive: true, force: true }));
  const probes = path.join(probeDir, 'probes.jsonl');
  const input = 'packages/protocol/src/plugins/projection.ts';
  const telegramAsset = 'apps/cli/assets/bundled-plugin-manifests/channel-telegram.json';
  const designAsset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const { repo, write } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/plugins/channel-telegram/package.json': '{"name":"@happier-dev/plugins-channel-telegram"}',
    'packages/plugins/channel-telegram/src/manifest.ts': 'export {};',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/design/src/manifest.ts': 'export {};',
    [input]: '["legacy", "legacy"]',
    [telegramAsset]: 'legacy',
    [designAsset]: 'legacy',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { appendFileSync, readFileSync } from 'node:fs';
      import { createHash } from 'node:crypto';
      const read = path => readFileSync(path, 'utf8');
      const projection = read(${JSON.stringify(input)});
      appendFileSync(${JSON.stringify(probes)}, JSON.stringify(projection) + '\\n');
      const expected = JSON.parse(projection);
      const assets = ${JSON.stringify([telegramAsset, designAsset])};
      const findings = assets.flatMap((asset, index) => {
        const plugin = 'plugins-' + asset.split('/').at(-1).slice(0, -5);
        if (!process.argv.includes(plugin) || read(asset) === expected[index]) return [];
        return [asset + ' ' + createHash('sha256').update(expected[index]).digest('hex')];
      });
      if (findings.length) {
        class BundledManifestDriftError extends Error {
          name = 'BundledManifestDriftError';
        }
        const reported = projection.startsWith('  ') ? findings.slice(0, 1) : findings;
        throw new BundledManifestDriftError(reported.map(finding => 'generated manifest is stale: ' + finding).join('\\n- '));
      }
    `,
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const packet = (contents, subject) => {
    write(input, contents);
    git('commit', '-qam', subject);
    return git('rev-parse', 'HEAD');
  };
  return { repo, git, packet, input, telegramAsset, designAsset, probeDir, probes };
}

test('bundled manifest freshness batches exact-parent parity and refuses new drift without reading history', async t => {
  const { repo, packet, input, telegramAsset, designAsset, probes } = manifestParityFixture(t);
  packet('["telegram v2", "legacy"]', 'introduce Telegram drift');
  const base = packet(' ["telegram v2", "legacy"]', 'preserve Telegram projection');
  const unchanged = packet('["telegram v2", "legacy"] ', 'unrelated Protocol edit');
  const bothStale = packet('["telegram v2", "design v2"]', 'also stale Design');
  const changedDrift = packet('["telegram v3", "legacy"]', 'introduce a different stale Telegram projection');
  const judge = async (tree, parent = base) => {
    const preexisting = [];
    const findings = await checkCommitBundledPluginManifestFreshness({ repo, base: parent, tree, paths: [input],
      env: process.env, reportPreexisting: fault => preexisting.push(fault) });
    return { findings, preexisting };
  };
  assert.deepEqual((await judge(unchanged)).findings, []);
  assert.deepEqual(fs.readFileSync(probes, 'utf8').trim().split('\n').map(JSON.parse), [
    '["telegram v2", "legacy"] ',
    ' ["telegram v2", "legacy"]',
  ], 'freshness probes only the candidate and exact parent');

  assert.deepEqual((await judge(bothStale)).findings, [`generated manifest is stale: ${designAsset}`]);
  assert.deepEqual((await judge(changedDrift)).findings, [`generated manifest is stale: ${telegramAsset}`]);

  const legacyParent = packet('  ["telegram v2", "design v2"]', 'historical first-finding manifest check');
  const bothInherited = packet('["telegram v2", "design v2"] ', 'preserve both stale projections');
  fs.writeFileSync(probes, '');
  const batched = await judge(bothInherited, bothStale);
  assert.deepEqual(batched.findings, []);
  assert.deepEqual(batched.preexisting.map(fault => fault.path), [telegramAsset, designAsset]);
  const captured = () => fs.readFileSync(probes, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(captured(), [
    '["telegram v2", "design v2"] ',
    '["telegram v2", "design v2"]',
  ], 'both inherited assets share one exact-parent probe');

  fs.writeFileSync(probes, '');
  assert.deepEqual(await judge(bothInherited, legacyParent), batched);
  assert.deepEqual(captured(), [
    '["telegram v2", "design v2"] ',
    '  ["telegram v2", "design v2"]',
    '  ["telegram v2", "design v2"]',
  ], 'a historical first-finding parent only needs a fallback for the omitted asset');
});

test('bundled manifest parent verdict is shared by writers and changes with generator inputs', async t => {
  const { repo, git, packet, input, telegramAsset, designAsset, probeDir, probes } = manifestParityFixture(t);
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'manifest fixture installation' });
  const parentBytes = ' ["telegram v2", "design v2"]';
  const parent = packet(parentBytes, 'inherited Telegram and Design drift');
  const first = packet('["telegram v2", "design v2"] ', 'first writer');
  const second = packet('["telegram v2", "design v2"]  ', 'second writer');
  const runNode = promisify(execFile);
  let writer = 0;
  const judge = async (base, tree, selected = input) => {
    const source = `
      import { checkCommitBundledPluginManifestFreshness } from ${JSON.stringify(new URL('./commitTreeEntryLoads.mjs', import.meta.url).href)};
      const [repo, base, tree, selected] = process.argv.slice(1);
      const inherited = [];
      const findings = await checkCommitBundledPluginManifestFreshness({ repo, base, tree, paths: [selected],
        env: process.env, reportPreexisting: ({ path }) => inherited.push(path) });
      console.log(JSON.stringify({ findings, inherited }));`;
    const { stdout } = await runNode(process.execPath, ['--input-type=module', '-e', source, repo, base, tree, selected],
      { env: { ...process.env, P03_COMMIT_TREE_HOST_TMP: probeDir, P03_CP_ARRIVED_AT: String(++writer) } });
    return JSON.parse(stdout);
  };
  const inherited = { findings: [], inherited: [telegramAsset, designAsset] };
  const count = bytes => fs.readFileSync(probes, 'utf8').trim().split('\n').map(JSON.parse).filter(line => line === bytes).length;
  assert.deepEqual(await Promise.all([judge(parent, first), judge(parent, second)]), [inherited, inherited]);
  assert.equal(count(parentBytes), 1, 'separate writers share one parent generator run');
  const sameTree = git('commit-tree', git('rev-parse', parent + '^{tree}'), '-m', 'same parent tree, different commit');
  assert.deepEqual(await judge(sameTree, first), inherited);
  assert.equal(count(parentBytes), 1);

  const telegramInput = 'packages/plugins/channel-telegram/src/manifest.ts';
  assert.deepEqual(await judge(parent, first, telegramInput), { findings: [], inherited: [telegramAsset] });
  assert.equal(count(parentBytes), 2, 'a different selected generator input set is checked');

  const changedBytes = ' ["telegram v3", "design v2"]';
  const changedParent = packet(changedBytes, 'changed generator input on parent');
  assert.deepEqual(await judge(changedParent, first, telegramInput), { findings: [`generated manifest is stale: ${telegramAsset}`], inherited: [] });
  assert.equal(count(changedBytes), 1, 'tracked input changes invalidate the parent verdict');
});

test('Action replay accepts only writes declared by the frozen renderer', async t => {
  const sdkOutput = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const metadataOutput = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
  const futureOutput = 'packages/protocol/src/actions/newCatalogProjection.generated.ts';
  const undisclosedOutput = 'packages/plugin-sdk/src/actions/dtos/undeclared.generated.ts';
  for (const extra of [null, undisclosedOutput]) {
    const { repo, tree } = miniatureRevision(t, {
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': `
        export function writeEmbeddedFeaturePolicies() {}
      `,
      [sdkOutput]: 'old',
      [metadataOutput]: 'old',
      [futureOutput]: 'old',
      [undisclosedOutput]: 'old',
      'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
        import { createHash } from 'node:crypto';
        import { mkdirSync, writeFileSync } from 'node:fs';
        import { dirname, resolve } from 'node:path';
        const root = resolve('../..');
        const outputs = ${JSON.stringify([sdkOutput, metadataOutput, futureOutput])}.map(path => resolve(root, path));
        const digest = createHash('sha256').update('rendered').digest('hex');
        for (const path of outputs) writeFileSync(path, 'rendered');
        const extra = ${JSON.stringify(extra)};
        if (extra) writeFileSync(resolve(root, extra), 'undeclared');
        const cache = resolve('node_modules/.cache/happier-action-type-map.json');
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, JSON.stringify({
          version: 1, outputPath: outputs[0], outputDigests: outputs.map(path => [path, digest]),
        }));
      `,
    });
    const scratch = path.join(repo, 'scratch');
    const alias = path.join(repo, 'scratch-alias');
    fs.mkdirSync(scratch);
    fs.symlinkSync(scratch, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const result = regenerateCommitOutputs({ repo, tree, outputs: [sdkOutput, metadataOutput],
      env: { ...process.env, P03_COMMIT_TREE_WORK_DIR: alias }, recordInputs() {} });
    if (extra) {
      await assert.rejects(result, { message: `generator wrote an unexpected path: ${extra}` });
    } else {
      const entries = new Map(await result);
      assert.deepEqual([...entries.keys()], [sdkOutput, metadataOutput]);
      for (const { blob } of entries.values()) {
        assert.equal(execFileSync('git', ['cat-file', 'blob', blob], { cwd: repo, encoding: 'utf8' }), 'rendered');
      }
      assert.equal(fs.readFileSync(path.join(repo, metadataOutput), 'utf8'), 'old');
    }
  }
});

test('bundled regeneration allows quiet CPU work but stops an idle renderer and its inspection child', { skip: process.platform === 'win32' }, async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const asset = 'apps/cli/assets/bundled-plugin-manifests/devcontainer.json';
  const { repo, tree } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': `
      export const EMBEDDED_FEATURE_POLICIES_OUTPUT = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
      export function writeEmbeddedFeaturePolicies() {}
    `,
    [asset]: '{}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { spawn } from 'node:child_process';
      import { writeBundledPluginPublicationFailures } from '${pathToFileURL(path.join(real, 'scripts/workspaces/bundledPluginPublicationFailure.mjs')).href}';
      writeBundledPluginPublicationFailures(process.argv[process.argv.indexOf('--daemon-output-root') + 1], []);
      if (process.env.TEST_EXIT_RENDERER) process.kill(process.pid, 'SIGKILL');
      const worker = \`
        const socket = require('node:net').connect(${server.address().port}, '127.0.0.1');
        socket.write(JSON.stringify([process.pid, process.ppid, \${process.ppid}]));
        const finish = () => socket.end('finished');
        socket.once('data', command => {
          if (String(command) !== 'exit') return finish();
          socket.once('data', finish);
          process.send('exit');
        });
      \`;
      spawn(process.execPath, ['-e', worker], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
        .once('message', () => process.exit(23));
    `,
  });
  let now = Math.floor(performance.now());
  let cpuTicks = 0;
  let procUnavailable = false;
  let workerPid, rendererPid, custodyPid;
  const original = execFileSync;
  const ps = t.mock.method(childProcess, 'execFileSync', (command, args, ...rest) => {
    if (command === 'getconf' && args[0] === 'CLK_TCK') return '100\n';
    if (command !== 'ps' || !args.includes('pid=,ppid=,time=')) return original(command, args, ...rest);
    const cpu = process.platform === 'linux' ? Math.floor(cpuTicks / 100) : cpuTicks / 100;
    return `${rendererPid} ${custodyPid} 00:00:00\n${workerPid} ${rendererPid} 00:00:${cpu}\n`;
  });
  const readFile = fs.readFileSync;
  const proc = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path !== `/proc/${workerPid}/stat` && path !== `/proc/${rendererPid}/stat`) return readFile(path, ...args);
    if (procUnavailable) throw Object.assign(new Error('process counters unavailable'), { code: 'EACCES' });
    const bytes = readFile(path, ...args);
    const end = bytes.lastIndexOf(')') + 2;
    const fields = bytes.slice(end).split(' ');
    fields[11] = path === `/proc/${workerPid}/stat` ? String(cpuTicks) : '0';
    fields[12] = '0';
    return bytes.slice(0, end) + fields.join(' ');
  });
  let custodyExit;
  const fork = childProcess.fork;
  const observeExit = t.mock.method(childProcess, 'fork', (...args) => {
    const child = fork(...args);
    custodyExit = once(child, 'exit');
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { ps.mock.restore(); proc.mock.restore(); observeExit.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const tick = () => { now += STALL_CPU_SAMPLE_MS; t.mock.timers.tick(STALL_CPU_SAMPLE_MS); };
  for (const outcome of ['healthy', 'stalled', 'exited']) {
    cpuTicks = 0;
    procUnavailable = outcome === 'healthy';
    const connected = once(server, 'connection');
    const rendered = regenerateCommitOutputs({ repo, tree, outputs: [asset], env: process.env });
    const [socket] = await Promise.race([connected, rendered]);
    [workerPid, rendererPid, custodyPid] = JSON.parse(String((await once(socket, 'data'))[0]));
    let finished = false;
    socket.once('data', () => { finished = true; });
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.on('error', error => { if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error; });
    for (let ms = 0; ms <= STALL_CPU_WINDOW_MS; ms += STALL_CPU_SAMPLE_MS) { cpuTicks += 100; tick(); }
    // esbuild pings consume about four ticks a minute. Linux ps reports a
    // whole second on rollover even though no sample reached 1% of a core.
    if (outcome === 'stalled') for (let ms = 0; ms < STALL_CPU_WINDOW_MS; ms += STALL_CPU_SAMPLE_MS) {
      cpuTicks += 4;
      tick();
    }
    if (outcome === 'exited') {
      socket.write('exit');
      await custodyExit;
    }
    // Let a surviving worker release stderr even on the failing implementation.
    if (!socket.destroyed) socket.end('finish');
    if (outcome === 'stalled') await assert.rejects(rendered, { code: 'commit_renderer_stalled' });
    else if (outcome === 'exited') await assert.rejects(rendered, /failed \(23\)/);
    else await rendered;
    await closed;
    assert.equal(finished, outcome === 'healthy', `inspection child survived ${outcome} renderer`);
  }
  await assert.rejects(regenerateCommitOutputs({ repo, tree, outputs: [asset],
    env: { ...process.env, TEST_EXIT_RENDERER: '1' } }), /SIGKILL/);
});

test('bundled manifest regeneration reports the failure from its private projection root', async t => {
  const asset = 'apps/cli/assets/bundled-plugin-manifests/devcontainer.json';
  const diagnostic = `generated manifest is stale: ${asset}`;
  const failureWriter = pathToFileURL(path.join(real, 'scripts/workspaces/bundledPluginPublicationFailure.mjs')).href;
  const { repo, tree } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': `
      export const EMBEDDED_FEATURE_POLICIES_OUTPUT = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
      export function writeEmbeddedFeaturePolicies() {}
    `,
    [asset]: '{}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      ${checkCapturedCliTools("process.env.HAPPIER_TEST_PROJECTION_CAPTURE_ARCHIVE === '1'")}
      import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
      const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
      writeBundledPluginPublicationFailures(output, [{
        packageName: '@happier-dev/plugins-devcontainer',
        pluginId: 'happier.devcontainer',
        diagnostic: { code: 'plugin_manifest_invalid', message: ${JSON.stringify(diagnostic)} },
      }]);
    `,
  });
  const invalidPlugin = error => error.message.includes('@happier-dev/plugins-devcontainer') && error.message.includes(diagnostic);
  const options = { repo, tree, outputs: [asset], env: process.env };
  let inputs;
  await assert.rejects(regenerateCommitOutputs({ ...options, recordInputs: captured => { inputs = captured; } }), invalidPlugin);
  assert.ok(inputs.includes('apps/cli'), 'recorded inputs still include the CLI workspace');
  await assert.rejects(regenerateCommitOutputs({ ...options, capturePaths: [...inputs, archiveFixturePath],
    env: { ...process.env, HAPPIER_TEST_PROJECTION_CAPTURE_ARCHIVE: '1' },
  }), invalidPlugin);
  assert.equal(fs.existsSync(path.join(repo, 'apps/cli/.project/tmp/bundled-plugin-publication/failures.json')), false);
});

test('scoped bundled manifest freshness captures plugin dependencies without judging their assets', async t => {
  const c = await sharedCheckout(t);
  const input = 'packages/plugins/channel-email/src/manifest.ts';
  const dependencyAsset = 'apps/cli/assets/bundled-plugin-manifests/channels.json';
  const tree = c.packet({ [input]: `${c.read(input)}\n// A source-only comment.\n`,
    [dependencyAsset]: 'fixture stale dependency asset\n' });
  let inputs;
  try {
    assert.deepEqual(await checkCommitBundledPluginManifestFreshness({
      repo: c.dir, tree, paths: [input], env: process.env, recordInputs: captured => { inputs = captured; },
    }), []);
  } finally {
    assert.ok(inputs?.includes('packages/plugins/channels'), 'capture must include the selected plugin dependency');
    assert.ok(!inputs.includes('packages/plugins/deploy-cloudflare'), 'capture must exclude unrelated plugins');
  }
});

test('scoped bundled manifest freshness reports the writer package failure', async t => {
  const c = await sharedCheckout(t);
  const input = 'packages/plugins/seo-dataforseo/src/manifest.ts';
  const tree = c.packet({ [input]: `${c.read(input)}\nthrow new Error('fixture manifest evaluation failed');\n` });
  const findings = await checkCommitBundledPluginManifestFreshness({
    repo: c.dir, tree, paths: [input], env: process.env,
  });
  assert.match(findings.join('\n'), /Bundled plugin package validation failed:\n- @happier-dev\/plugins-seo-dataforseo: .*fixture manifest evaluation failed/u);
});

test('rolling website rendering reproduces the real Action and bundled plugin catalog bytes', async t => {
  const c = await sharedCheckout(t);
  const generator = 'apps/website/scripts/generate-actions-catalog.mjs';
  const { writeEmbeddedFeaturePolicies } = await import('../../packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  const { renderRollingGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  await writeEmbeddedFeaturePolicies({ repoRoot: c.dir });
  execFileSync(process.execPath, ['--conditions=happier-source',
    '--import', './packages/cli-common/registerSourceRuntime.mjs', generator], { cwd: c.dir });
  const paths = ['actions-catalog.js', 'actions-catalog-entries.js', 'bundled-plugins.ts']
    .map(file => `apps/website/src/r11/generated/${file}`);
  const expected = Object.fromEntries(paths.map(file => [file, c.read(file)]));
  const stale = c.packet(Object.fromEntries(paths.map(file => [file, '// intentionally stale\n'])));
  // The writer must read the stale Git tree and leave dirty working bytes alone.
  for (const file of paths) c.write(file, '// dirty shared copy\n');
  const options = { repo: c.dir, paths: [generator], env: process.env };
  const rendered = new Map(await renderRollingGeneratedOutputs({ ...options, tree: stale }));
  assert.deepEqual([...rendered.keys()].sort(), [...paths].sort());
  for (const file of paths) {
    assert.equal(Buffer.from(rendered.get(file).content, 'base64').toString('utf8'), expected[file]);
    assert.equal(c.read(file), '// dirty shared copy\n');
  }
  assert.deepEqual(await renderRollingGeneratedOutputs({ ...options, tree: c.packet(expected) }), []);
});

test('post-commit verification catches stale SDK projections from the exact candidate', { timeout: 900_000 }, async t => {
  const c = await sharedCheckout(t);
  const files = [
    'packages/plugin-sdk/src/index.browser.ts',
    'packages/plugin-sdk/API.md',
    'packages/plugin-sdk/src/ui/build/publicToolchainCompatibility.generated.ts',
  ];
  const originals = Object.fromEntries(files.map(file => [file, c.read(file)]));
  const tree = c.packet(Object.fromEntries(files.map(file => [file, originals[file] + '\n'])));
  for (const file of files) c.write(file, originals[file]);
  const result = await runCommitGate({ repo: c.dir, phase: 'post-commit', base: c.head, tree });
  assert.equal(result.verdict, 'refused', JSON.stringify(result));
  assert.equal(result.check, 'generated output freshness');
  for (const file of files) assert.ok(result.findings.includes(file), JSON.stringify(result));

  const dto = 'packages/plugin-sdk/src/actions/dtos/pluginActionDtoShapes.generated.ts';
  const originalDto = c.read(dto);
  const dtoTree = c.packet({ [dto]: originalDto + '\n' });
  c.write(dto, originalDto);
  const dtoResult = await runCommitGate({ repo: c.dir, phase: 'post-commit', base: c.head, tree: dtoTree });
  assert.equal(dtoResult.verdict, 'refused', JSON.stringify(dtoResult));
  assert.equal(dtoResult.check, 'generated output freshness');
  assert.ok(dtoResult.findings.includes(dto), JSON.stringify(dtoResult));
});

test('the catalog entry prepares ignored UI assets from the captured source before importing native leaves', async t => {
  const c = await sharedCheckout(t);
  const { ENTRY_GRAPHS, loadEntryGraph } = await import('../../apps/stack/scripts/perf/entry-load.mjs');
  const graph = ENTRY_GRAPHS.find(graph => graph.id === 'ui-catalog');
  assert.ok(graph);
  // Match the exact-tree harness's existing Protocol input preparation.
  const { writeEmbeddedFeaturePolicies } = await import(path.join(c.dir,
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs'));
  await writeEmbeddedFeaturePolicies({ repoRoot: c.dir });
  assert.equal(fs.existsSync(path.join(c.dir,
    'apps/ui/sources/components/atmosphere/backdropWorkletCore.generated.js')), false);
  // Voice has its own registry assertions; this regression exercises the catalog import graph.
  const result = await loadEntryGraph({ ...graph, testFiles: ['sources/agents/catalog/catalog.test.ts'] },
    { repoDir: c.dir, signal: t.signal });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

async function sharedCheckout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-tree-checkout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  const git = (args, input) => execFileSync('git', args, { cwd: dir, env, input, encoding: 'utf8', maxBuffer: 2 ** 30 });
  git(['init', '-q']);
  const objects = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: real, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, '.git/objects/info/alternates'), `${path.join(objects, 'objects')}\n`);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: real, encoding: 'utf8' }).trim();
  git(['update-ref', 'HEAD', head]);
  git(['read-tree', head]);
  const { extractRevision } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
  const { mountCapturedWorkspaceDependencies } = await import('./buildInputConvergence.mjs');
  const { readWorkspacePackages } = await import('../../packages/cli-common/sourceRuntimeEntries.mjs');
  await extractRevision({ repoDir: dir, revision: head, outputDir: dir });
  const workspaceDirs = [...(await readWorkspacePackages(dir)).values()].map(w => path.relative(dir, w.root)).filter(Boolean);
  await mountCapturedWorkspaceDependencies({ sourceDir: real, captureDir: dir, workspaceDirs });
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  // A lane's packet: its own working-tree edits, committed from HEAD in a private index (no worktree).
  const packet = (files, from = head) => {
    for (const [name, value] of Object.entries(files)) write(name, value);
    const index = path.join(dir, '.git', `packet-${process.hrtime.bigint()}`);
    const penv = { ...env, GIT_INDEX_FILE: index };
    execFileSync('git', ['read-tree', from], { cwd: dir, env: penv });
    for (const [name, value] of Object.entries(files)) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: value, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${name}`], { cwd: dir, env: penv });
    }
    const tree = execFileSync('git', ['write-tree'], { cwd: dir, env: penv, encoding: 'utf8' }).trim();
    fs.rmSync(index, { force: true });
    return tree;
  };
  return { dir, head, git, read, write, packet };
}

test('refuses a packet that needs a producer existing only as an uncommitted edit in the shared checkout', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  // The uncommitted producer edit (the 1f986f64d8a shape: a consumer reads a registration only the
  // checkout has). A namespace read is invisible to the textual producer-closure check.
  c.write(PRODUCER, `${c.read(PRODUCER)}\nexport const GATE_TREE_PRODUCER = 'uncommitted';\n`);
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}
import * as gateTreeProducer from './projectWorkersActionIdsV1.js';
if (!('GATE_TREE_PRODUCER' in gateTreeProducer)) throw new Error('GATE_TREE_PRODUCER is not committed');
` });
  const result = await commitTreeEntryLoads({ repo: c.dir, base: c.head, tree, installDir: c.dir, graphIds: ['protocol-service-placement-actions'] });
  assert.deepEqual(result.selected, ['protocol-service-placement-actions']);
  assert.equal(result.findings.length, 1, JSON.stringify(result));
  assert.match(result.findings[0], /^protocol-service-placement-actions: .*GATE_TREE_PRODUCER is not committed/);
});

test('accepts a packet unrelated to a broken uncommitted edit elsewhere in the shared checkout', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  c.write(BROKEN, `${c.read(BROKEN)}\nexport const = ;\n`);
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}\n// An unrelated packet.\n` });
  const result = await commitTreeEntryLoads({ repo: c.dir, base: c.head, tree, installDir: c.dir,
    graphIds: ['protocol-managed-credential-delivery', 'protocol-service-placement-actions'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.deepEqual(result.results.map(r => r.status), ['passed', 'passed']);
});

test('does not blame a packet for an entry graph its base already fails', { timeout: 900_000 }, async (t) => {
  const c = await sharedCheckout(t);
  const brokenBase = c.git(['commit-tree', c.packet({ [BROKEN]: `${c.read(BROKEN)}\nexport const = ;\n` }), '-p', c.head, '-m', 'broken base']).trim();
  const tree = c.packet({ [ENTRY]: `${c.read(ENTRY)}\n// An unrelated packet on a broken HEAD.\n` }, brokenBase);
  const result = await commitTreeEntryLoads({ repo: c.dir, base: brokenBase, tree, installDir: c.dir, graphIds: ['protocol-managed-credential-delivery'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.equal(result.preexisting.length, 1, JSON.stringify(result));
  assert.match(result.preexisting[0], /^protocol-managed-credential-delivery: /);
});

test('readies the real server routes with an isolated Home database', { timeout: 900_000 }, async () => {
  const result = await commitTreeEntryLoads({ repo: real, base: 'HEAD', tree: 'HEAD', graphIds: ['server-routes'] });
  assert.deepEqual(result.findings, [], JSON.stringify(result));
  assert.deepEqual(result.results.map(({ graph, status }) => ({ graph, status })), [
    { graph: 'server-routes', status: 'passed' },
  ], JSON.stringify(result));
});

test('reports a new missing route Action when the base fails server readiness', { timeout: 900_000 }, async t => {
  const c = await sharedCheckout(t);
  const route = 'apps/server/sources/app/reviews/readRoutes.ts';
  const source = c.read(route);
  const binding = "homeDomainActionPathForMethod('review.get', 'POST')";
  assert.ok(source.includes(binding));
  const tree = c.packet({ [route]: source.replace(binding, "homeDomainActionPathForMethod('fixture.missingReview', 'POST')") });
  const options = { repo: c.dir, base: c.head, tree };
  const selection = await selectCommitTreeEntryGraphs({ ...options, phase: 'commit' });
  assert.ok(selection.selected.includes('server-routes'), JSON.stringify(selection));
  const request = { ...options, graphIds: ['server-routes'] };
  const healthyBase = await commitTreeEntryLoads(request);
  assert.deepEqual(healthyBase.preexisting, [], JSON.stringify(healthyBase));
  assert.equal(healthyBase.findings.length, 1, JSON.stringify(healthyBase));
  assert.match(healthyBase.findings[0], /^server-routes: .*phase=registration Unknown action spec: fixture\.missingReview/u);

  const env = {
    ...process.env,
    HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '0',
    HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '0',
    HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '0',
    AUTH_SIGNUP_PROVIDERS: '',
  };
  const result = await commitTreeEntryLoads({ ...request, env });
  assert.deepEqual(result.preexisting, [], JSON.stringify(result));
  assert.deepEqual(result.findings, healthyBase.findings, JSON.stringify(result));
  const base = await commitTreeEntryLoads({ ...request, tree: c.head, env });
  assert.deepEqual(base.findings, [], JSON.stringify(base));
  assert.equal(base.preexisting.length, 1, JSON.stringify(base));
  assert.match(base.preexisting[0], /^server-routes: .*phase=ready No login methods are available/u);
});

test('selects server route composition for the 1f986f64d8a incident', async t => {
  const request = { repo: real, base: '1f986f64d8a~1', tree: '1f986f64d8a' };
  const refs = [request.base, request.tree].map(ref => `${ref}^{tree}`);
  const types = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
    cwd: real, encoding: 'utf8', input: `${refs.join('\n')}\n`,
  }).trim().split('\n');
  if (types.some((type, i) => type === `${refs[i]} missing`)) {
    t.skip('this checkout does not contain the historical incident trees');
    return;
  }
  assert.deepEqual(types, ['tree', 'tree']);
  const selection = await selectCommitTreeEntryGraphs(request);
  assert.ok(selection.selected.includes('server-routes'), JSON.stringify(selection));
});

test('selects only the entry graphs whose workspace closure owns a changed path', async () => {
  const git = (...args) => execFileSync('git', args, { cwd: real, encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD');
  const unchanged = await selectCommitTreeEntryGraphs({ repo: real, base: head, tree: head });
  assert.deepEqual(unchanged.selected, []);
  // A changed UI file reaches the UI graphs, never the server or the Protocol entries.
  const ui = await selectCommitTreeEntryGraphs({ repo: real, base: head, tree: (() => {
    const index = path.join(os.tmpdir(), `select-index-${process.pid}`);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    execFileSync('git', ['read-tree', head], { cwd: real, env });
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: real, input: '// ui\n', encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},apps/ui/sources/gateTreeSelection.ts`], { cwd: real, env });
    const tree = execFileSync('git', ['write-tree'], { cwd: real, env, encoding: 'utf8' }).trim();
    fs.rmSync(index, { force: true });
    return tree;
  })() });
  assert.ok(ui.selected.includes('ui-catalog'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('server'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('server-routes'), JSON.stringify(ui));
  assert.ok(!ui.selected.includes('protocol-service-placement-actions'), JSON.stringify(ui));
});


function miniatureRevision(t, files, { initialBranch } = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-revision-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE']) delete env[name];
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const write = (name, bytes) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), bytes);
  };
  git('init', '-q', ...(initialBranch ? ['-b', initialBranch] : []));
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  write('package.json', '{"private":true,"type":"module"}');
  write('.gitignore', 'node_modules/\ndist/\n');
  write('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n  - "packages/*"\n  - "packages/plugins/*"\n');
  for (const [name, bytes] of Object.entries(files)) write(name, bytes);
  git('add', '.');
  git('commit', '-qm', 'selected revision');
  return { repo, tree: git('rev-parse', 'HEAD'), write, git };
}

test('Action DTO publication skips SDK implementation edits but keeps additions and removals of support imports', async t => {
  const sdk = 'packages/plugin-sdk/src/deploymentTargets.ts';
  const source = 'export const deployment = true;\n';
  const { repo, tree: base, write } = miniatureRevision(t, {
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': 'throw Error("unnecessary Action derivation");',
    [sdk]: source,
  });
  const change = text => {
    write(sdk, text);
    execFileSync('git', ['add', sdk], { cwd: repo });
    return execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  };
  const implementation = change('export const deployment = false;\n');
  const support = change("export type { Result } from './actions/dtos/pluginActionDtoSupport.generated.js';\n");
  const options = { repo, base, tree: implementation, paths: [sdk], env: process.env };
  assert.equal(await publicationRenderScope(options), 'none');
  assert.deepEqual((await renderRegisteredProductOutputs(options)).entries, []);
  assert.equal(await publicationRenderScope({ ...options, tree: support }), 'full');
  assert.equal((await renderRegisteredProductOutputs({ ...options, tree: support, scopedOnly: true })).requiresFullPreparation, true);
  assert.equal(await publicationRenderScope({ ...options, base: support }), 'full');
  assert.equal(await publicationRenderScope({ ...options, paths: [sdk, 'packages/protocol/src/actions/actionSpecs.ts'] }), 'full');
  assert.equal(await publicationRenderScope({ ...options, paths: [sdk, 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts'] }), 'full');
});

test('SDK support changes publish real DTO aliases', async t => {
  const c = await sharedCheckout(t);
  const schema = 'packages/protocol/src/actions/actionSpecs.ts';
  const sdk = 'packages/plugin-sdk/src/deploymentTargets.ts';
  const output = 'packages/plugin-sdk/src/actions/dtos/pluginActionDtoSupport.generated.ts';
  const base = c.packet({
    [schema]: c.read(schema) + '\nexport type GateSupportOperand = { gateValue: string };\n',
  });
  assert.doesNotMatch(c.read(output), /\bGateSupportOperand\b/u);
  const tree = c.packet({
    [sdk]: c.read(sdk) + "\nexport type { GateSupportOperand as DeploymentOperand } from './actions/dtos/pluginActionDtoSupport.generated.js';\n",
  }, base);
  const { entries } = await renderRegisteredProductOutputs({ repo: c.dir, base, tree, paths: [sdk], env: process.env });
  const emitted = new Map(entries).get(output);
  assert.ok(emitted, 'SDK support re-export must change the generated support module');
  const source = Buffer.from(emitted.content, 'base64').toString('utf8');
  assert.match(source, /export type GateSupportOperand\b/u);
  assert.match(source, /\bgateValue\b/u);
  assert.doesNotMatch(source, /export type DeploymentOperand\b/u);
});

test('an SDK edit still renders Protocol exports without running the unrelated Action compiler', async t => {
  const sdk = 'packages/plugin-sdk/src/deploymentTargets.ts';
  const output = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': 'throw Error("unnecessary Action derivation");',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/protocol/scripts/hostProvidedModules.mjs': "export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';",
    'packages/protocol/scripts/generate-exports.mjs': `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
      appendFileSync(process.env.PROTOCOL_EXPORT_TEST_RUNS, 'run\\n');
      if (readFileSync('${output}', 'utf8') !== 'projected') writeFileSync('${output}', 'projected');`,
    [output]: 'old',
    [sdk]: 'export const deployment = true;',
  });
  write(sdk, 'export const deployment = false;');
  execFileSync('git', ['add', sdk], { cwd: repo });
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, encoding: 'utf8' }).trim();
  const runs = path.join(repo, 'runs');
  const options = { repo, base, tree, paths: [sdk], env: { ...process.env, PROTOCOL_EXPORT_TEST_RUNS: runs } };
  assert.equal(await publicationRenderScope(options), 'full');
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'initial' });
  const previous = await renderRegisteredProductOutputs(options);
  assert.deepEqual(previous.generatedModuleTables, new Set([output]));
  const { entries, inputs } = previous;
  assert.deepEqual(entries, [[output, { mode: '100644', content: Buffer.from('projected').toString('base64') }]]);
  // A new parent can force the bundled renderer to run again without changing the host projection.
  let last = previous;
  const replay = async (file, content) => {
    write(file, content);
    git('add', file);
    last = await renderRegisteredProductOutputs({ ...options, tree: git('write-tree') }, last);
    return last;
  };
  assert.deepEqual((await replay('apps/cli/src/session.ts', 'export const session = true;')).entries, entries);
  assert.deepEqual((await replay('apps/stack/scripts/utils/proc/admission_client.mjs', 'export const admission = true;')).entries, entries);
  assert.equal(fs.readFileSync(runs, 'utf8'), 'run\n');
  assert.deepEqual((await replay('apps/cli/package.json', '{"name":"@happier-dev/cli"}')).entries, entries);
  assert.equal(fs.readFileSync(runs, 'utf8'), 'run\nrun\n');
  await replay('pnpm-lock.yaml', 'lockfileVersion: 9');
  assert.equal(fs.readFileSync(runs, 'utf8'), 'run\nrun\nrun\n');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'replacement' });
  assert.deepEqual((await replay('apps/cli/src/session.ts', 'export const session = false;')).entries, entries);
  assert.equal(fs.readFileSync(runs, 'utf8'), 'run\nrun\nrun\nrun\n');
  assert.deepEqual((await replay(output, 'projected')).entries, []);
  const { runtimeGeneratedInputsChanged } = await import('./commitTreeEntryLoads.mjs');
  const rerender = path => runtimeGeneratedInputsChanged({ ...options, inputs, paths: [path] });
  assert.equal(rerender('scripts/workspaces/commitPackageTypecheck.mjs'), false);
  assert.equal(rerender('scripts/workspaces/workspacePackageBuildLock.mjs'), true);
  assert.equal(rerender('packages/protocol/scripts/generate-exports.mjs'), true);
  assert.equal(rerender('apps/cli/package.json'), true);
});

test('Protocol and plugin UI edits render scoped exports but escalate multi-plugin work before rendering', async t => {
  const protocol = 'packages/protocol/src/usage/coach.ts';
  const action = 'packages/protocol/src/actions/executor/workflowAccountActions.ts';
  const consumers = ['apps/ui/sources/compose.ts', 'apps/server/sources/run.ts', 'apps/cli/src/send.ts'];
  const sdkEntry = 'packages/sdk/scripts/generateActions.ts';
  const sdkOutput = 'packages/sdk/src/actions/generated.ts';
  const markdown = 'packages/protocol/src/messages/markdownPlainText.ts';
  const routes = ['actionSpecFamilies', 'actionSpecFamiliesAsync', 'actionRpcRegistrations']
    .map(name => 'packages/protocol/src/actions/' + name + '.generated.ts');
  const approval = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
  const ui = 'packages/plugin-ui/src/ShareSheet.tsx';
  const output = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
  const props = 'export type Props = { note: string };\n';
  const component = 'export const Sheet = () => <></>;\n';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@happier-dev/cli"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import '../../../../${protocol}';
      import '../../../../${ui}';
      throw Error('unexpected bundled render');`,
    'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts': '',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/peer/package.json': '{"name":"@happier-dev/plugins-peer"}',
    'packages/plugin-ui/package.json': '{"name":"@happier-dev/plugin-ui"}',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/protocol/scripts/hostProvidedModules.mjs': "export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';",
    'packages/protocol/scripts/generate-exports.mjs': `import { writeFileSync } from 'node:fs'; writeFileSync('${output}', 'projected');`,
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': 'throw Error("unexpected rolling writer")',
    'packages/plugin-sdk/scripts/projectCatalogMetadata.mjs': `
      export function projectCatalogMetadata({repoRoot}) {
        return {outputs:new Map([[repoRoot + '/${approval}', 'approved']])};
      }`,
    'packages/protocol/scripts/generateActionSpecFamilies.mjs': `
      import { fileURLToPath } from 'node:url';
      export function renderCatalogOutputs() {
        return new Map(${JSON.stringify(routes)}.map(path => [fileURLToPath(new URL('../../../' + path, import.meta.url)), 'route']));
      }`,
    ...Object.fromEntries(routes.map(path => [path, 'old'])),
    [approval]: 'old',
    [action]: props,
    ...Object.fromEntries(consumers.map(path => [path, 'export {};'])),
    [sdkEntry]: `import { copyFileSync } from 'node:fs'; copyFileSync('${action}', '${sdkOutput}');`,
    [sdkOutput]: 'old',
    [protocol]: props,
    [markdown]: 'export const limit = 1;',
    [ui]: props + component,
    [output]: 'old',
  });
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  const { renderBundledProductOutputs, renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'initial' });
  const change = (path, content) => {
    write(path, content);
    git('add', path);
    return { repo, base, tree: git('write-tree'), paths: [path], env: process.env, rollingOwnsOutputs: true };
  };
  const revised = props.replace('string', 'string | number');
  const actionPacket = change(action, revised);
  assert.equal(await publicationRenderScope(actionPacket), 'scoped');
  for (const path of consumers) write(path, 'export const send = true;');
  git('add', ...consumers);
  const mixed = { ...actionPacket, tree: git('write-tree'), paths: [action, ...consumers] };
  assert.equal(await publicationRenderScope(mixed), 'scoped');
  assert.deepEqual((await renderBundledProductOutputs({ ...mixed, scopedOnly: true })).files, []);
  const actionRender = await renderRuntimeGeneratedOutputs({ ...mixed, scopedOnly: true });
  assert.deepEqual(actionRender.files, [...routes.map(key => [key, 'route']), [approval, 'approved'], [sdkOutput, revised]]);
  assert.equal(await publicationRenderScope({ ...mixed, paths: [...mixed.paths, 'pnpm-lock.yaml'] }), 'full');
  assert.equal(await publicationRenderScope({ ...actionPacket, paths: [action, sdkEntry] }), 'full');
  for (const path of consumers) change(path, 'export {};');
  change(action, props);
  const isolated = change(markdown, 'export const limit = 2;');
  assert.equal(await publicationRenderScope(isolated), 'scoped');
  assert.deepEqual((await renderBundledProductOutputs({ ...isolated, scopedOnly: true })).files, []);
  assert.deepEqual((await renderRegisteredProductOutputs({ ...isolated, scopedOnly: true })).entries.map(([key]) => key), [output]);
  change(markdown, 'export const limit = 1;');
  for (const [path, runtime] of [[protocol, ''], [ui, component]]) {
    const typeEdit = change(path, props.replace('string', 'string | number') + runtime);
    assert.equal(await publicationRenderScope(typeEdit), 'scoped', path);
    const testEdit = change(path.replace(/\.tsx?$/, '.test.ts'), 'export {};\n');
    const packet = { ...testEdit, paths: [path, ...testEdit.paths] };
    assert.equal(await publicationRenderScope(packet), 'scoped', path);
    if (path === protocol) {
      const inline = await renderRuntimeGeneratedOutputs({ ...packet, scopedOnly: true });
      assert.deepEqual(inline.files, [...routes.map(key => [key, 'route']), [approval, 'approved']]);
      assert.equal((await renderRegisteredProductOutputs({ ...packet, rollingOwnsOutputs: false, scopedOnly: true })).requiresFullPreparation, true);
    }
    assert.deepEqual((await renderRegisteredProductOutputs({ ...packet, scopedOnly: true })).entries.map(([key]) => key), [output]);
    assert.deepEqual((await renderBundledProductOutputs({ ...typeEdit, scopedOnly: true })).files, []);
    const rendered = await renderRegisteredProductOutputs({ ...typeEdit, scopedOnly: true });
    assert.deepEqual(rendered.entries, [[output, { mode: '100644', content: Buffer.from('projected').toString('base64') }]]);
    const valueEdit = change(path, props + runtime + 'export const value = true;\n');
    assert.equal(await publicationRenderScope(valueEdit), path === protocol ? 'scoped' : 'full', path);
    assert.equal((await renderBundledProductOutputs({ ...valueEdit, scopedOnly: true })).requiresFullPreparation, true);
    change(path, props + runtime);
  }
  const jsxRuntimeEdit = change(ui, '/** @jsxRuntime classic */\n' + props + component);
  assert.equal(await publicationRenderScope(jsxRuntimeEdit), 'full');
});

test('revision bundles resolve candidate-only entry points and never load primary workspace dist', async t => {
  const entry = 'packages/plugins/machine-ssh/src/index.ts';
  const stale = 'packages/plugins/machine-ssh/dist/stale.js';
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const generated = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts';
  const { repo, tree, write } = miniatureRevision(t, {
    [entry]: "import { value, policy } from '@happier-dev/protocol'; export default [value, policy];",
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol","exports":{".":{"happier-source":"./src/index.ts","default":"./dist/index.js"}}}',
    'packages/protocol/src/index.ts': `export const value = "judged revision";
      export { EMBEDDED_FEATURE_BUILD_POLICY_RAW as policy } from "./features/embeddedFeaturePolicies.generated.js";`,
    [generator]: fs.readFileSync(path.join(real, generator), 'utf8'),
    '.github/feature-policy/preview.json': '{"buildPolicy":{"allow":["judged.feature"]}}',
    '.github/feature-policy/production.json': '{}',
    'packages/plugins/machine-ssh/src/stale.ts': "export { value } from '../dist/stale.js';",
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
  });
  fs.rmSync(path.join(repo, entry));
  write('packages/protocol/src/index.ts', 'export const value = "primary checkout";');
  write(stale, 'export const value = "primary dist only";');
  const require = createRequire(import.meta.url);
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.symlinkSync(path.dirname(require.resolve('esbuild/package.json')), path.join(repo, 'node_modules/esbuild'), 'junction');
  // The resolver used to be imported from the primary checkout. The implementation
  // is the same production module, supplied through its real path in this fixture.
  fs.symlinkSync(path.join(real, 'packages/cli-common/sourceRuntimeEntries.mjs'),
    path.join(repo, 'packages/cli-common/sourceRuntimeEntries.mjs'), 'file');
  const { revisionSourceBundler } = await import('./revisionSourceBundle.mjs');
  const bundle = await revisionSourceBundler({ repo, rev: tree, preloadRoots: ['packages'] });
  const build = name => bundle.esbuild.build({ absWorkingDir: repo, entryPoints: [path.join(repo, name)],
    bundle: true, write: false, format: 'esm', logLevel: 'silent', plugins: [bundle.plugin] });
  const selected = await build(entry);
  assert.match(selected.outputFiles[0].text, /judged revision/);
  assert.match(selected.outputFiles[0].text, /judged\.feature/);
  assert.equal(fs.existsSync(path.join(repo, generated)), false);
  assert.doesNotMatch(selected.outputFiles[0].text, /primary checkout/);
  await build('packages/plugins/machine-ssh/src/stale.ts').catch(() => {});
  assert.ok(bundle.missing.some(line => line.includes(stale)), 'a primary dist file cannot satisfy an import');
});

test('entry graph generation and workspace resolution stay inside the judged tree', async t => {
  const entry = 'packages/protocol/src/probe.mjs';
  const { repo, tree, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
      { id: 'isolated', entry: '${entry}', cwd: '.', args: [] }
    ];`,
    'apps/stack/scripts/build/source_revision.mjs': `
      import { writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      import { selected } from '@happier-dev/protocol';
      export async function deriveRevisionGeneratedInputs({ captureDir }) {
        await writeFile(join(captureDir, 'generated-by-tree'), selected);
      }
    `,
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol","type":"module","exports":"./src/index.mjs"}',
    'packages/protocol/src/index.mjs': "export const selected = 'judged';",
    [entry]: `
      import assert from 'node:assert/strict';
      import { readFile } from 'node:fs/promises';
      import { selected } from '@happier-dev/protocol';
      assert.equal(selected, 'judged');
      assert.equal(await readFile('generated-by-tree', 'utf8'), 'judged');
      await assert.rejects(import('@happier-dev/primary-only'), { code: 'ERR_MODULE_NOT_FOUND' });
    `,
  });
  write('node_modules/@happier-dev/primary-only/package.json', '{"type":"module","exports":"./index.mjs"}');
  write('node_modules/@happier-dev/primary-only/index.mjs', "export const selected = 'primary';");
  write('packages/protocol/src/index.mjs', "export const selected = 'primary';");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-isolated-load-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['isolated'], root });
  assert.deepEqual(result.results.map(row => row.status), ['passed'], JSON.stringify(result));
});

test('an archived gate runner launches capped entry loads using the exact worktree',
  { skip: process.platform !== 'linux' }, async t => {
    const { GIT_WORKER_TOOL_PATHS } = await import('./commitPackageTypecheck.mjs');
    const runner = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-archived-entry-runner-'));
    t.after(() => fs.rmSync(runner, { recursive: true, force: true }));
    for (const relativePath of GIT_WORKER_TOOL_PATHS) {
      const destination = path.join(runner, relativePath);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.cpSync(path.join(real, relativePath), destination, { recursive: true, filter: source => path.basename(source) !== 'node_modules' });
    }
    fs.symlinkSync(path.join(real, 'node_modules'), path.join(runner, 'node_modules'), 'junction');
    const { commitTreeEntryLoads } = await import(pathToFileURL(path.join(runner, 'scripts/workspaces/commitTreeEntryLoads.mjs')).href);
    const entry = 'packages/sample/src/index.mjs';
    const { repo, tree, write } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
        { id: 'archive', entry: '${entry}', cwd: 'packages/sample', args: [] }
      ];`,
      'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
      [entry]: 'export const value = "exact";',
    });
    write(entry, 'throw new Error("executed the editable checkout");');
    const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['archive'], installDir: real });
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]), [['archive', 'passed']], JSON.stringify(result));
  });

test('a signalled runtime entry does not produce a code verdict', { skip: process.platform === 'win32' }, async t => {
  const entry = 'packages/sample/src/index.mjs';
  const { repo, tree } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
      { id: 'fixture', entry: '${entry}', cwd: 'packages/sample', args: [] }
    ];`,
    'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/sample/package.json': '{"name":"@fixture/sample"}',
    [entry]: "process.kill(process.pid, 'SIGTERM');",
  });
  await assert.rejects(commitTreeEntryLoads({ repo, base: tree, tree, graphIds: ['fixture'] }),
    /entry-load admission did not return a verdict \(exit 75\)/u);
});

test('overlaps the daemon and CLI probes only when admission covers both', async t => {
  const { HEAVYWEIGHT_COMMAND_RESOURCES } = await import('../../apps/stack/scripts/utils/dev_targets/command_resources.mjs');
  const { memoryKiB } = HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'];
  const entry = 'apps/cli/src/index.mjs';
  const graphIds = ['daemon', 'cli', 'fixture-other'];
  const { repo, tree } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/stack/bin/hstack-exec': '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n',
    'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(
      graphIds.map(id => ({ id, entry, cwd: 'apps/cli', args: [id] })))};
    `,
    [entry]: `
      import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
      import { watch } from 'node:fs/promises';
      import { join } from 'node:path';
      const id = process.argv[2];
      const dir = process.env.ENTRY_FIXTURE_RECORDS;
      const events = join(dir, 'events');
      appendFileSync(events, id + ' start ' + process.env.GOMAXPROCS + '\\n');
      if (process.env.EXPECT_CORE_GRAPH_OVERLAP === '1' && id !== 'fixture-other') {
        const peer = join(dir, id === 'cli' ? 'daemon' : 'cli');
        const changes = watch(dir, { signal: AbortSignal.timeout(10_000) });
        // Subscribe first so a peer starting during the check cannot be missed.
        const next = changes.next();
        writeFileSync(join(dir, id), '');
        if (!existsSync(peer)) {
          await next;
          while (!existsSync(peer)) await changes.next();
        }
        await changes.return();
      }
      appendFileSync(events, id + ' finish\\n');
    `,
  });
  fs.chmodSync(path.join(repo, 'apps/stack/bin/hstack-exec'), 0o755);
  for (const [workers, floor, overlap] of [[2, memoryKiB, true], [1, memoryKiB, false], [2, memoryKiB - 1, false]]) {
    const records = fs.mkdtempSync(path.join(repo, 'probe-records-'));
    const env = { ...process.env, GOMAXPROCS: '2', HAPPIER_ADMISSION_WORKERS: String(workers),
      HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB: String(floor), ENTRY_FIXTURE_RECORDS: records,
      EXPECT_CORE_GRAPH_OVERLAP: overlap ? '1' : '0' };
    const result = await commitTreeEntryLoads({ repo, base: tree, tree, graphIds, env, root: path.join(repo, '.git') });
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]),
      graphIds.map(id => [id, 'passed']), JSON.stringify(result));
    const events = fs.readFileSync(path.join(records, 'events'), 'utf8').trim().split('\n');
    if (overlap) {
      assert.deepEqual(events.slice(0, 2).sort(), ['cli start 1', 'daemon start 1']);
      assert.deepEqual(events.slice(2, 4).sort(), ['cli finish', 'daemon finish']);
      assert.deepEqual(events.slice(4), ['fixture-other start 2', 'fixture-other finish']);
    } else {
      assert.deepEqual(events, graphIds.flatMap(id => [`${id} start 2`, `${id} finish`]));
    }
  }
});

test('the synchronous scope ignores a UI-only packet for CLI and daemon and keeps both for a CLI input', async t => {
  const registry = [
    { id: 'cli', entry: 'apps/cli/src/index.ts' },
    { id: 'daemon', entry: 'apps/cli/src/daemon/startDaemon.ts' },
    { id: 'ui-catalog', entry: 'apps/ui/sources/catalog.test.ts', testFiles: ['sources/catalog.test.ts'] },
  ];
  const { repo, tree, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(registry)};`,
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/ui/package.json': '{"name":"@fixture/ui"}',
    'apps/cli/src/index.ts': 'export {};\n',
    'apps/cli/src/daemon/startDaemon.ts': 'export {};\n',
    'apps/ui/sources/catalog.test.ts': 'export {};\n',
  });
  const commit = (path, value) => {
    write(path, value);
    execFileSync('git', ['add', '--', path], { cwd: repo });
    execFileSync('git', ['commit', '-qm', path], { cwd: repo });
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  };
  const ui = commit('apps/ui/sources/ui.ts', 'export {};\n');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: tree, tree: ui, phase: 'commit' })).selected, []);
  const cli = commit('apps/cli/src/index.ts', 'export const cli = 1;\n');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: ui, tree: cli, phase: 'commit' })).selected, ['cli', 'daemon']);
});

test('keeps bundled manifest reports available after the rolling writer takes ownership', async t => {
  const graphId = 'bundled-plugin-manifests';
  const protocolInput = 'packages/protocol/src/usage/usageAnalyticsContracts.ts';
  const pluginInput = 'packages/plugins/telemetry/src/manifest.ts';
  const output = 'apps/cli/src/plugins/projection/registry/sources/generatedBundledActionCliHelp.ts';
  const registry = 'apps/stack/scripts/perf/entry-graphs.mjs';
  const { repo, tree: base, write } = miniatureRevision(t, {
    [registry]: fs.readFileSync(path.join(real, registry)),
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/cli/src/index.ts': 'export {};\n',
    'apps/cli/src/daemon/startDaemon.ts': 'export {};\n',
    'packages/protocol/package.json': '{"name":"@fixture/protocol","dependencies":{"@fixture/schema":"workspace:*"}}',
    'packages/schema/package.json': '{"name":"@fixture/schema"}',
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const selected = async file => {
    const tree = git('rev-parse', 'HEAD');
    write(file, '// fixture input\n');
    git('add', '--', file);
    git('commit', '-qm', file);
    return (await selectCommitTreeEntryGraphs({ repo, base: tree, tree: 'HEAD', phase: 'commit' })).selected;
  };

  for (const file of [protocolInput, pluginInput, output, 'packages/schema/src/result.ts']) {
    assert.ok((await selected(file)).includes(graphId), file);
  }
  const rolling = await selectCommitTreeEntryGraphs({ repo, base, tree: 'HEAD', phase: 'commit',
    rollingOwnsOutputs: true });
  assert.ok(rolling.graphs.includes(graphId), 'explicit exact-graph checks remain available');
  assert.ok(!rolling.selected.includes(graphId), 'the automatic runtime verifier leaves freshness to the writer');
  assert.ok(!(await selected('apps/cli/src/daemon/other.ts')).includes(graphId));
  assert.ok(!(await selected('apps/ui/sources/other.ts')).includes(graphId));
  assert.ok(!(await selected('packages/plugins/telemetry/src/manifest.test.ts')).includes(graphId));
  assert.ok(!(await selectCommitTreeEntryGraphs({ repo, base, tree: 'HEAD', phase: 'deferred' })).selected.includes(graphId));
});

test('exact-tree entry loads and their descendants run in a capped Linux scope',
  { skip: process.platform !== 'linux' || process.env.HAPPIER_TEST_USER_SYSTEMD !== '1' }, async t => {
    const entry = 'packages/sample/src/index.mjs';
    const { repo, tree } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
        { id: 'sample', entry: '${entry}', cwd: 'packages/sample', args: [] }
      ];`,
      [entry]: `
        import assert from 'node:assert/strict';
        import { readFileSync } from 'node:fs';
        const location = readFileSync('/proc/self/cgroup', 'utf8').trim().split('::')[1];
        const cap = readFileSync('/sys/fs/cgroup' + location + '/memory.max', 'utf8').trim();
        assert.equal(Number(cap), 6 * 1024 ** 3, 'descendant memory.max in ' + location);
      `,
      'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
    });
    const result = await commitTreeEntryLoads({
      repo, base: tree, tree, graphIds: ['sample'], phase: 'commit', root: path.join(repo, '.git'),
    });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.results.map(({ graph, status }) => [graph, status]), [['sample', 'passed']], JSON.stringify(result));
  });

test('reports the exact entry graph when its Linux memory cap kills a child',
  { skip: process.platform !== 'linux' || process.env.HAPPIER_TEST_USER_SYSTEMD !== '1' }, async t => {
    const entry = 'packages/sample/src/index.mjs';
    const graphIds = ['before-memory-sample', 'memory-sample', 'after-memory-sample'];
    const testCgroup = fs.readFileSync('/proc/self/cgroup', 'utf8').trim();
    const scopePrefix = `happier-jobs-${process.pid}-`;
    const { repo, tree } = miniatureRevision(t, {
      'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(
        graphIds.map(id => ({ id, entry, cwd: 'packages/sample', args: [id] })))};`,
      [entry]: `
        import assert from 'node:assert/strict';
        import { readFileSync, writeFileSync } from 'node:fs';
        import { execFileSync } from 'node:child_process';
        import { basename } from 'node:path';
        if (process.argv[2] === 'memory-sample') {
          const membership = readFileSync('/proc/self/cgroup', 'utf8').trim();
          assert.notEqual(membership, ${JSON.stringify(testCgroup)}, 'fixture must have a separate scope');
          const location = membership.split('::')[1];
          const unit = basename(location);
          assert.ok(unit.startsWith(${JSON.stringify(scopePrefix)}) && /^[a-f0-9-]{36}\\.scope$/.test(unit.slice(${scopePrefix.length})),
            'expected a gate scope created by the test process');
          assert.ok(location.endsWith('/happier-jobs.slice/' + unit));
          const controlGroup = execFileSync('systemctl', ['--user', 'show', '--property=ControlGroup', '--value', unit], { encoding: 'utf8' });
          assert.equal(controlGroup.trim(), location);
          execFileSync('systemctl', ['--user', 'set-property', '--runtime', unit, 'MemoryMax=192M', 'MemorySwapMax=0'], { stdio: 'pipe' });
          const cgroup = '/sys/fs/cgroup' + location;
          const memoryMax = Number(readFileSync(cgroup + '/memory.max', 'utf8').trim());
          const memorySwapMax = readFileSync(cgroup + '/memory.swap.max', 'utf8').trim();
          assert.equal(memoryMax, 192 * 1024 ** 2);
          assert.equal(memorySwapMax, '0');
          const record = process.env.HAPPIER_TEST_ENTRY_OOM_RECORD;
          const startedAt = Date.now();
          const localEvents = () => readFileSync(cgroup + '/memory.events.local', 'utf8').trim();
          const before = localEvents();
          writeFileSync(record, JSON.stringify({ unit, memoryMax, memorySwapMax, startedAt, before }));
          try {
            execFileSync(process.execPath, ['-e', 'Buffer.alloc(256 * 1024 ** 2, 5);'], { stdio: 'pipe' });
          } finally {
            writeFileSync(record, JSON.stringify({ unit, memoryMax, memorySwapMax, startedAt, before,
              elapsedMs: Date.now() - startedAt, after: localEvents() }));
          }
        }
      `,
      'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/sample/package.json': '{"name":"@fixture/sample"}',
    });
    const record = path.join(repo, 'scope-oom.json');
    try {
      await assert.rejects(commitTreeEntryLoads({
        repo, base: tree, tree, graphIds, phase: 'commit', root: path.join(repo, '.git'),
        env: { ...process.env, HAPPIER_TEST_ENTRY_OOM_RECORD: record },
      }), { message: 'entry-load memory limit exceeded while checking memory-sample' });
    } finally {
      if (fs.existsSync(record)) t.diagnostic(fs.readFileSync(record, 'utf8'));
    }
  });

test('post-commit entry loads attribute only newly failed entries and retain actionable diagnostics', async t => {
  const entry = 'packages/protocol/src/index.mjs';
  const state = 'packages/protocol/fixture-state';
  const stale = 'apps/cli/assets/bundled-plugin-manifests/database-workbench.json';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify([
      { id: 'bundled-manifests', entry, cwd: '.', args: ['bundled-manifests'] },
      { id: 'other-entry', entry, cwd: '.', args: ['other-entry'] },
    ])};`,
    [entry]: `
      import { readFileSync } from 'node:fs';
      const revised = readFileSync('${state}', 'utf8') === 'candidate';
      if (revised) {
        console.error('bundled-plugins: phase=generation-and-publication');
        console.error('worker resourceUsage={"pid":' + process.pid + '}');
      }
      if (process.argv[2] === 'bundled-manifests') throw new Error('generated output differs: ${stale}');
      if (revised) throw new Error('unrelated entry cannot load');
    `,
    'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    [state]: 'base',
  });
  write(state, 'candidate');
  git('add', '--', state);
  git('commit', '-qm', 'candidate');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-stable-entry-failure-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = await commitTreeEntryLoads({ repo, base, tree: git('rev-parse', 'HEAD'), phase: 'deferred', root });
  assert.deepEqual(result.findings, [`other-entry: ${entry}: unrelated entry cannot load`]);
  assert.deepEqual(result.preexisting, [`bundled-manifests: ${entry}: generated output differs: ${stale}`]);
});

test('route composition subsumes standalone server startup and defers preparation probes', async t => {
  const server = 'apps/server/sources/flavors/light/main.ts';
  const routes = 'apps/server/sources/app/api/api.ts';
  const producer = 'apps/server/scripts/prepare.mjs';
  const registry = [
    { id: 'server', entry: server },
    { id: 'prepare-fixture', entry: producer, preparationComponent: 'apps/server' },
  ];
  const { repo, tree: base, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = ${JSON.stringify(registry)};`,
    'apps/server/package.json': '{"name":"@fixture/server"}',
    [server]: 'export {};\n',
    [routes]: 'export {};\n',
    [producer]: 'export {};\n',
  });
  write(routes, 'export const routes = 1;\n');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', routes);
  git('commit', '-qm', 'candidate');
  const tree = git('rev-parse', 'HEAD');
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base, tree, phase: 'commit' })).selected, ['server-routes']);
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base: tree, tree, phase: 'commit', fullCommitScope: true })).selected, ['server-routes']);
  assert.deepEqual((await selectCommitTreeEntryGraphs({ repo, base, tree, phase: 'deferred' })).selected, ['prepare-fixture']);
});

test('Action DTO freshness runs only after publication and skips unrelated paths', async t => {
  const producer = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  const schema = 'packages/protocol/src/execution/runs/responseSchemas.ts';
  const output = 'packages/plugin-sdk/src/actions/dtos/executionRunControlActionDtos.generated.ts';
  const secondOutput = 'packages/plugin-sdk/src/actions/dtos/plansActionDtos.generated.ts';
  const unrelated = 'unrelated.txt';
  const { repo, tree: base, write } = miniatureRevision(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    [schema]: 'export type Value = string;',
    [output]: 'export type Value = string;',
    [unrelated]: 'export const other = 1;',
    [producer]: [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      "appendFileSync(process.env.ACTION_DTO_TEST_RUNS, 'checked\\n');",
      "const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');",
      "if (read('../../protocol/src/execution/runs/responseSchemas.ts') !== read('../src/actions/dtos/executionRunControlActionDtos.generated.ts')) {",
      "  console.error('ActionDtoDriftError: is stale ' + Buffer.from(" + JSON.stringify(output) + ").toString('hex') + ' | is missing output ' + Buffer.from(" + JSON.stringify(secondOutput) + ").toString('hex'));",
      "  process.exitCode = 1;",
      "}",
    ].join('\n'),
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const runs = path.join(repo, 'runs');
  const env = { ...process.env, ACTION_DTO_TEST_RUNS: runs };
  const gate = async (phase, ...paths) => {
    git('add', '--', ...paths);
    return await runCommitGate({ repo, base, tree: git('write-tree'), phase, env });
  };

  write(unrelated, 'export const other = 2;');
  assert.equal((await gate('post-commit', unrelated)).verdict, 'pass');
  assert.equal(fs.existsSync(runs), false);

  write(schema, 'export type Value = number;');
  assert.equal((await gate('commit', schema)).verdict, 'pass');
  assert.equal(fs.existsSync(runs), false);
  const stale = await gate('post-commit', schema);
  assert.equal(stale.verdict, 'refused');
  assert.equal(stale.check, 'generated output freshness');
  assert.deepEqual(stale.findings, [output, secondOutput]);

  assert.equal(fs.readFileSync(runs, 'utf8'), 'checked\n');
});

test('rolling Action DTO drift is attributed to the introducing commit, reused across roots, and incomplete on a crash', {
  skip: process.platform === 'win32',
}, async t => {
  const { rollingBroadReport } = await import('./commitPackageTypecheck.mjs');
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  const graph = 'plugin-sdk-action-type-map';
  const producer = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  const schema = 'packages/protocol/src/home/governance/projection.ts';
  const generated = 'packages/plugin-sdk/src/actions/dtos/accountApiTokensActionDtos.generated.ts';
  const unrelated = 'apps/ui/sources/fixture.ts';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-action-dto-verdict-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { repo, tree: base, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [
      { id: '${graph}', entry: '${producer}', cwd: 'packages/plugin-sdk', args: ['--check'] }
    ];`,
    'apps/stack/scripts/build/source_revision.mjs': 'export function deriveRevisionGeneratedInputs() {}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    'packages/plugin-sdk/package.json': '{"name":"@fixture/sdk","dependencies":{"@fixture/protocol":"workspace:*"}}',
    [producer]: `
      import { appendFileSync, readFileSync } from 'node:fs';
      appendFileSync(process.env.ACTION_DTO_TEST_RUNS, 'projected\\n');
      const schema = readFileSync('../../${schema}', 'utf8');
      if (schema.includes('CRASH')) process.kill(process.pid, 'SIGTERM');
      if (schema !== readFileSync('../../${generated}', 'utf8')) {
        if (process.env.HAPPIER_ACTION_DTO_PROBE !== '1') throw new Error('missing Action DTO probe mode');
        console.error('ActionDtoDriftError: is stale ' + Buffer.from('${generated}').toString('hex'));
        process.exitCode = 1;
      }
    `,
    [schema]: 'export type Value = string;',
    [generated]: 'export type Value = string;',
    [unrelated]: 'export const other = 1;',
  });
  const gitAt = cwd => (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const git = gitAt(repo);
  const commit = (file, value) => {
    write(file, value);
    git('commit', '-qam', file, '-m', 'Lane: ACTION-DTO-FIXTURE');
    return git('rev-parse', 'HEAD');
  };
  const entryLoads = fileURLToPath(new URL('./commitTreeEntryLoads.mjs', import.meta.url));
  write('scripts/workspaces/runCommitPostChecks.sh', `exec "$ACTION_DTO_TEST_NODE" "$ACTION_DTO_TEST_CONTROLLER" --post-commit --base "$1" --tree "$2" --ledger "$HAPPIER_COMMIT_TYPECHECK_DIR/entry-loads.jsonl"
`);
  const state = path.join(root, 'report');
  fs.mkdirSync(state);
  const runs = path.join(root, 'runs');
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state, P03_COMMIT_TREE_HOST_TMP: root, ACTION_DTO_TEST_RUNS: runs,
    ACTION_DTO_TEST_NODE: process.execPath, ACTION_DTO_TEST_CONTROLLER: entryLoads };
  const post = message => posts.push(message);
  const posts = [];
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'fixture dependency install' });
  const green = commit(unrelated, 'export const other = 2;');
  const drift = commit(schema, 'export type Value = number;');
  const head = commit(unrelated, 'export const other = 3;');
  for (const phase of ['commit', 'report']) {
    assert.ok(!(await selectCommitTreeEntryGraphs({ repo, base, tree: head, phase })).selected.includes(graph));
  }

  assert.equal(await rollingBroadReport({ repo, env, recorded: base, head, post }), 10);
  assert.equal(posts.length, 1);
  assert.match(posts[0], new RegExp(`exact commit ${drift} adds.*parent ${green}`));
  assert.match(posts[0], /P03-COMMIT-CHECKS → ACTION-DTO-FIXTURE, P03 ORCH/u);
  assert.ok(posts[0].includes(generated));
  assert.equal(fs.readFileSync(runs, 'utf8'), 'projected\n'.repeat(2));

  const clone = path.join(root, 'clone');
  git('clone', '-q', repo, clone);
  await publishDependencyRefreshMarker({ installDir: clone, identity: 'fixture dependency install' });
  const cached = await commitTreeEntryLoads({ repo: clone, base: green, tree: head, root: path.join(root, 'happier-commit-tree'),
    env, phase: 'deferred' });
  assert.equal(cached.findings.length, 1);
  assert.equal(fs.readFileSync(runs, 'utf8'), 'projected\n'.repeat(2));

  const crash = commit(schema, 'export type Value = "CRASH";');
  assert.equal(await rollingBroadReport({ repo, env, recorded: head, head: crash, post }), 75);
  assert.match(fs.readFileSync(path.join(state, 'verdicts.log'), 'utf8'), new RegExp(`BROAD-REPORT-incomplete commit=${crash} exit=75`));
  assert.equal(fs.readFileSync(path.join(state, 'rolling-head-broad'), 'utf8'), head);
  assert.equal(posts.length, 1);
});

test('the publication gate refuses stale Protocol exports after a source file is added', { timeout: 900_000 }, async t => {
  const c = await sharedCheckout(t);
  const added = 'packages/protocol/src/zzCommitGateExportsFixture.ts';
  const tree = c.packet({ [added]: 'export const gateFixture = true;\n' });
  // Only the candidate contains the new public subpath.
  fs.unlinkSync(path.join(c.dir, added));
  const stale = await runCommitGate({ repo: c.dir, base: c.head, tree });
  assert.equal(stale.verdict, 'refused', JSON.stringify(stale));
  assert.match(stale.findings.join('\n'), /pnpm --filter @happier-dev\/protocol generate:exports/u);

  // Removing the extra source restores the already-generated projection.
  const fresh = await runCommitGate({ repo: c.dir, base: tree, tree: c.head });
  assert.equal(fresh.verdict, 'pass', JSON.stringify(fresh));
});

test('a non-runtime local import closure finding refuses the exact tree before entry probes', async t => {
  const entry = 'packages/protocol/src/index.ts';
  const { repo, tree: base, write } = miniatureRevision(t, {
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    [entry]: 'export const supported = 1;\n',
  });
  write(entry, "export { missing } from './missing.js';\n");
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', entry);
  git('commit', '-qm', 'candidate');
  const tree = git('rev-parse', 'HEAD');
  const fast = await runCommitGate({ repo, base, tree });
  assert.equal(fast.verdict, 'refused', JSON.stringify(fast));
  assert.equal(fast.check, 'local import closure');
  assert.ok(fast.findings.some(finding => finding.includes('./missing.js')));
  const deferred = await runCommitGate({ repo, base, tree, phase: 'post-commit' });
  assert.equal(deferred.check, 'producer closure');
  assert.ok(deferred.findings.some(finding => finding.includes('missing')));
});

test('verified graph inputs skip repeat probes across unrelated commits and invalidate when an input changes', async t => {
  const entry = 'packages/protocol/src/index.mjs';
  const unrelated = 'packages/unrelated/src/index.mjs';
  const graph = 'fixture';
  const { repo, tree: initial, write } = miniatureRevision(t, {
    'apps/stack/scripts/perf/entry-graphs.mjs': `export const ENTRY_GRAPHS = [{ id: '${graph}', entry: '${entry}' }];`,
    'packages/protocol/package.json': '{"name":"@fixture/protocol"}',
    'packages/unrelated/package.json': '{"name":"@fixture/unrelated"}',
    [entry]: 'export const value = 1;',
    [unrelated]: 'export const other = 1;',
  });
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'fixture installed dependency generation' });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-entry-reuse-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  let probes = 0;
  const run = async (base, tree) => commitTreeEntryLoads({ repo, base, tree, graphIds: [graph], phase: 'commit', root,
    compareAdmittedEntryLoads: async ({ selected }) => {
      probes += selected.length;
      return { findings: [], preexisting: [], results: selected.map(graph => ({ graph, status: 'passed', elapsedMs: 10 })), timings: {} };
    },
  });
  const commit = (name, value) => {
    write(name, value);
    git('add', '--', name);
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  await run(initial, initial);
  const unrelatedTree = commit(unrelated, 'export const other = 2;');
  assert.equal((await run(initial, unrelatedTree)).results[0]?.status, 'passed');
  assert.equal(probes, 1);
  const changed = commit(entry, 'export const value = 2;');
  await run(unrelatedTree, changed);
  assert.equal(probes, 2);
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'refreshed dependency generation' });
  await run(unrelatedTree, changed);
  assert.equal(probes, 3);
});

test('SDK Action publication skips specification tests and prepares policy for a standalone writer', async t => {
  const entry = 'packages/sdk/scripts/generateActions.ts';
  const settings = 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts';
  const translation = 'apps/ui/sources/text/translations/features/de.ts';
  const output = 'packages/sdk/src/actions/generated.ts';
  const spec = 'packages/protocol/src/actions/specs/deployments.test.ts';
  const writer = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'p03-sdk-scratch-observation-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const observed = path.join(scratch, 'mounted.json');
  const { repo, tree } = miniatureRevision(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    [writer]: fs.readFileSync(path.join(real, writer), 'utf8'),
    '.github/feature-policy/preview.json': '{"buildPolicy":{"allow":["candidate.feature"]}}',
    '.github/feature-policy/production.json': '{"buildPolicy":{"allow":["candidate.feature"]}}',
    [spec]: 'export {};',
    [settings]: 'throw Error("unrelated Settings writer");',
    [translation]: 'export {};',
    [entry]: `
      import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
      const root = process.cwd();
      const marker = root + '.owner.json';
      writeFileSync(process.env.P03_TEST_MOUNT_OBSERVATION, JSON.stringify({
        root, owner: existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null,
      }));
      copyFileSync('packages/protocol/src/features/embeddedFeaturePolicies.generated.ts', ${JSON.stringify(output)});
    `,
    [output]: 'stale',
  });
  const { renderRuntimeGeneratedOutputs, runtimeGeneratedInputsChanged } = await import('./commitTreeEntryLoads.mjs');
  const options = { repo, base: tree, tree, env: { ...process.env,
    P03_COMMIT_TREE_WORK_DIR: scratch, P03_TEST_MOUNT_OBSERVATION: observed,
  } };
  assert.equal(runtimeGeneratedInputsChanged({ ...options, paths: [spec] }), false);
  const result = await renderRuntimeGeneratedOutputs({ ...options, paths: [entry, spec] });
  const retry = { ...options, inputs: result.inputs, inlinePaths: [entry, spec] };
  assert.equal(runtimeGeneratedInputsChanged({ ...options, paths: [translation] }), true,
    'a new translation packet needs its Settings projection');
  assert.equal(runtimeGeneratedInputsChanged({ ...retry, paths: [translation] }), false,
    'a parent translation change must not repeat the SDK Action render');
  assert.equal(runtimeGeneratedInputsChanged({ ...retry, paths: [translation, writer] }), true,
    'a simultaneous change to the feature policy writer invalidates the render');
  assert.equal(runtimeGeneratedInputsChanged({ ...retry, paths: [translation], inlinePaths: [entry, translation] }), true,
    'a packet gaining a Settings input must run its new writer');
  assert.equal(result.files[0]?.[0], output);
  assert.match(result.files[0][1], /candidate\.feature/u);
  const mounted = JSON.parse(fs.readFileSync(observed, 'utf8'));
  if (process.platform === 'linux') {
    assert.equal(mounted.owner?.purpose, 'commit-scratch', 'an interrupted standalone render can be reclaimed');
  }
  assert.equal(fs.existsSync(mounted.root), false, 'a successful render releases the extracted tree');
  assert.equal(fs.existsSync(mounted.root + '.owner.json'), false, 'a successful render releases the scratch registration');
});

test('the Settings English projection prepares embedded feature policy on a Settings-only commit', async t => {
  const producer = 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts';
  const input = 'apps/ui/sources/text/translations/en.ts';
  const output = 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts';
  const policy = 'packages/protocol/src/features/embeddedFeaturePolicies.generated.js';
  const { repo, tree } = miniatureRevision(t, {
    'apps/ui/package.json': '{"name":"@fixture/ui","type":"module"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      export function writeEmbeddedFeaturePolicies({ repoRoot }) {
        writeFileSync(join(repoRoot, ${JSON.stringify(policy)}), 'prepared');
      }
    `,
    'packages/protocol/src/features/fixture.ts': 'export {};',
    [producer]: `
      import { readFileSync, writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(output)}, readFileSync(${JSON.stringify(policy)}));
    `,
    [input]: 'export {};',
    [output]: 'old',
  });
  const { renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  const result = await renderRuntimeGeneratedOutputs({ repo, base: tree, tree, paths: [input], env: process.env });
  assert.deepEqual(result.files, [[output, 'prepared']]);
});

test('a hosted Artifact guest source edit renders and verifies its JSON from the candidate', async t => {
  const producer = 'packages/protocol/scripts/generate-artifact-html-guest.mjs';
  const input = 'packages/protocol/src/artifacts/artifactHtmlFrameAdmissionV1.ts';
  const output = 'packages/protocol/src/artifacts/artifactHtmlGuest.generated.json';
  const { repo, tree } = miniatureRevision(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    [producer]: `
      import { readFileSync, writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(output)}, JSON.stringify(readFileSync(${JSON.stringify(input)}, 'utf8')));
    `,
    [input]: 'export const guestScript = "candidate";',
    [output]: '"stale"',
  });
  const { renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  const rendered = await renderRuntimeGeneratedOutputs({ repo, base: tree, tree, paths: [input], env: process.env });
  assert.deepEqual(rendered.files, [[output, JSON.stringify('export const guestScript = "candidate";')]]);
  assert.equal(rendered.verified(output), true);
});

test('a Website route metadata edit renders the English and localized outputs from the candidate', async t => {
  const producer = 'apps/website/scripts/i18n-dump-route-meta.mjs';
  const authored = 'apps/website/src/i18n/messages/overlays/.parts/routeMeta.ca.json';
  const english = 'apps/website/src/i18n/generated/routeMeta.en.json';
  const localized = 'apps/website/src/data/routeMetaI18n.ts';
  const { repo, tree } = miniatureRevision(t, {
    'apps/website/package.json': '{"name":"@fixture/website","type":"module"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    [producer]: `
      import { readFileSync, writeFileSync } from 'node:fs';
      if (!process.argv.includes('--write-locales')) throw Error('missing locale render');
      writeFileSync(${JSON.stringify(english)}, 'current English output');
      writeFileSync(${JSON.stringify(localized)}, readFileSync(${JSON.stringify(authored)}));
    `,
    [authored]: 'new localized copy',
    [english]: 'old English output',
    [localized]: 'old localized copy',
  });
  const { renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  const rendered = await renderRuntimeGeneratedOutputs({
    repo, base: tree, tree, paths: [authored], env: process.env,
  });
  assert.deepEqual(rendered.files, [[english, 'current English output'], [localized, 'new localized copy']]);
  assert.equal(rendered.verified(english), true);
  assert.equal(rendered.verified(localized), true);
});

for (const partial of [false, true]) test((partial ? 'partial' : 'empty')
  + ' plugin selection skips unrelated edits but follows a newly connected CLI importer', async t => {
  const shared = 'packages/shared/src/feature.ts';
  const bridge = 'apps/cli/src/bridge.ts';
  const unrelated = 'packages/protocol/src/other.ts';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts': '',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/shared/package.json': '{"name":"@happier-dev/shared"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/design/src/manifest.ts': partial
      ? 'export * from "../../../shared/src/feature.ts";'
      : 'export * from "../../../../apps/cli/src/bridge.ts";',
    'packages/plugins/peer/package.json': '{"name":"@happier-dev/plugins-peer"}',
    'packages/plugins/peer/src/manifest.ts': 'export * from "../../../../apps/cli/src/bridge.ts";',
    [shared]: 'export const value = 0;',
    [bridge]: 'export {};',
    [unrelated]: 'export {};',
  });
  const { renderBundledProductOutputs, recordedGeneratedInputsChanged } = await import('./commitTreeEntryLoads.mjs');
  const render = async (path, contents, previous) => {
    write(path, contents);
    git('add', path);
    return renderBundledProductOutputs({ repo, base, tree: git('write-tree'), paths: [shared], env: process.env, scopedOnly: true, previous });
  };
  const initial = await render(shared, 'export const value = 1;');
  assert.deepEqual(initial.files, []);
  assert.deepEqual([...initial.selected], partial ? ['plugins-design'] : []);
  // The peer still reads this bridge. Refresh the walk, then reuse it on
  // further parent moves until the bridge actually connects to our feature.
  const refreshed = await render(bridge, 'export const peer = 1;', initial);
  assert.deepEqual([...refreshed.selected], [...initial.selected]);
  const trace = path.join(repo, 'trace');
  const prior = process.env.GIT_TRACE2_EVENT;
  let next;
  try {
    process.env.GIT_TRACE2_EVENT = trace;
    next = await render(unrelated, 'export const other = 1;', refreshed);
    next = await render(unrelated, 'export const other = 2;', next);
  } finally {
    if (prior === undefined) delete process.env.GIT_TRACE2_EVENT;
    else process.env.GIT_TRACE2_EVENT = prior;
  }
  const reads = fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(event => event.event === 'start' && event.argv[1] === 'cat-file');
  assert.equal(reads.length, 0, 'unrelated edits should not repeat a completed selection walk');
  assert.equal(recordedGeneratedInputsChanged(next.inputs, [bridge]), true);
  const linked = await render(bridge, 'export * from "../../../packages/shared/src/feature.ts";', next);
  assert.equal(linked.requiresFullPreparation, true);
});

for (const boardReplay of [false, true]) test(boardReplay
  ? 'a bundled product render skips unrelated board scripts but follows imports and literal reads'
  : 'a bundled product render keeps full-only native outputs on retry after a clean full pass', async t => {
  const shared = 'packages/protocol/src/shared.ts';
  const board = 'scripts/board/watchBoard.mjs';
  const tool = 'scripts/workspaces/laneWorktree.mjs';
  const message = 'packages/protocol/src/messages/unrelated.ts';
  const cli = 'apps/cli/src/pluginTitle.ts';
  const design = 'packages/plugins/design/src/manifest.ts';
  const output = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
  const native = 'packages/protocol/src/agents/codex/nativeHomePolicy.ts';
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-selection-')), 'runs');
  t.after(() => fs.rmSync(path.dirname(log), { recursive: true, force: true }));
  const suite = 'packages/tests/suites/core-e2e/accountSignOut.sharedWork.live.mjs';
  const placement = 'packages/protocol/src/actions/clientRoutedActionIds.generated.ts';
  const harness = 'packages/tests/scripts/run-extended-db-docker.mjs';
  const helper = 'packages/tests/src/testkit/auth.ts';
  const { repo, tree: base, write, git } = miniatureRevision(t, {
    'packages/tests/package.json': '{"name":"@happier-dev/tests","type":"module"}',
    [suite]: 'export const title = "initial";',
    [placement]: 'export type Id = "initial";',
    [harness]: 'export const title = "initial";',
    [helper]: 'export const title = "initial";',
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common","devDependencies":{"@happier-dev/tests":"workspace:*"}}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    ...Object.fromEntries(['design', 'reader', 'peer'].map(id =>
      ['packages/plugins/' + id + '/package.json', JSON.stringify({ name: '@happier-dev/plugins-' + id })])),
    [board]: 'export const title = "initial";',
    [tool]: 'export const title = "initial";',
    [message]: 'export const unrelated = 0;',
    'pnpm-lock.yaml': 'lockfileVersion: "9.0"',
    'scripts/board/banner.mjs': '',
    [shared]: 'export const value = 0;',
    'apps/cli/src/unrelated.ts': 'export const unrelated = 0;',
    'apps/cli/src/banner.ts': '',
    [cli]: 'export const title = "initial";',
    'packages/plugins/design/src/fixture.test-support.ts': 'import "../../../../apps/cli/src/unrelated.ts";',
    'packages/plugins/design/src/ui/mount.testSupport.tsx': 'import "../../../../../apps/cli/src/unrelated.ts";',
    'packages/plugins/design/src/platform/fixtures/team.ts': 'import "../../../../../../apps/cli/src/unrelated.ts";',
    'packages/plugins/design/src/title.test-support.ts': 'export { title } from "../../../../apps/cli/src/pluginTitle.ts";',
    'packages/plugins/design/src/fixtures/linked.ts': 'export { title } from "../title.test-support.ts";',
    [design]: 'export { title } from "./fixtures/linked.ts";',
    'packages/plugins/reader/src/manifest.ts': 'export { title } from "../../design/src/manifest.ts";',
    'packages/plugins/peer/src/manifest.ts': 'export const title = "peer";',
    [output]: 'initial',
    [native]: 'initial',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
      import '../../../../packages/protocol/src/shared.ts';
      import { title as label } from '../../../../packages/plugins/reader/src/manifest.ts';
      import { getCompileCacheDir } from 'node:module';
      const title = label + readFileSync('apps/cli/src/banner.ts', 'utf8');
      writeFileSync(${JSON.stringify(log + '.cache')}, getCompileCacheDir() ?? '');
      const selected = process.argv.filter((_, i) => process.argv[i - 1] === '--workspace');
      appendFileSync(${JSON.stringify(log)}, selected.sort().join(',') + '\\n');
      // Only a full publication writes the Protocol native-home projection.
      const native = ${JSON.stringify(native)};
      if ((!selected.length || selected.length === 3) && title !== readFileSync(native, 'utf8')) writeFileSync(native, title);
      const file = ${JSON.stringify(output)};
      writeFileSync(${JSON.stringify(log + '.banner')}, readFileSync('scripts/board/banner.mjs'));
      if (title !== readFileSync(file, 'utf8')) writeFileSync(file, title);
    `,
  });
  const { renderBundledProductOutputs } = await import('./commitTreeEntryLoads.mjs');
  const render = async (file, source, previous) => {
    write(file, source);
    git('add', file);
    return await renderBundledProductOutputs({
      repo, base, tree: git('write-tree'), paths: [shared], previous,
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: undefined, NODE_COMPILE_CACHE: undefined },
    });
  };
  const expected = title => new Map([output, native].map(file => [file, Buffer.from(title).toString('base64')]));
  if (boardReplay) {
    const typeEdit = await render(shared, 'export const value: number = 0;');
    assert.deepEqual(typeEdit.files, []);
    assert.equal(fs.existsSync(log), false, 'type-only Protocol input must not run the bundled writer');
    const initial = await render(shared, 'export const value = 1;', typeEdit);
    const unrelated = await render(board, 'export const title = "unrelated";', initial);
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1,
      'an unreferenced board edit must not repeat the bundled writer');
    const linked = await render(cli, 'export { title } from "../../../scripts/board/watchBoard.mjs";', unrelated);
    assert.deepEqual(new Map(linked.files), expected('unrelated'));
    const changed = await render(board, 'export const title = "from board";', linked);
    assert.deepEqual(new Map(changed.files), expected('from board'));
    const literal = await render('scripts/board/banner.mjs', '// updated', changed);
    assert.equal(fs.readFileSync(log + '.banner', 'utf8'), '// updated');
    const afterLiteral = await render(board, 'export const title = "still linked";', literal);
    assert.deepEqual(new Map(afterLiteral.files), expected('still linked'));
    fs.unlinkSync(path.join(repo, board));
    git('add', board);
    const removed = await render(cli, 'export const title = "local";', afterLiteral);
    assert.deepEqual(new Map(removed.files), expected('local'));
    const afterRemoval = await render(cli, 'export const title = "new local";', removed);
    assert.deepEqual(new Map(afterRemoval.files), expected('new local'));
    const runs = () => fs.readFileSync(log, 'utf8').trim().split('\n').length;
    const before = runs();
    const moved = await render(message, 'export const unrelated = 2;', afterRemoval);
    assert.equal(runs(), before, 'unread Protocol source must reuse the bundled writer result');
    const spec = 'packages/plugins/design/src/view.test.ts';
    const testOnly = await render(spec, 'export const title = "fixture";', moved);
    assert.equal(runs(), before, 'a new plugin test outside the runtime graph must not repeat all inspectors');
    const workspace = await render(tool, 'export const title = "changed";', testOnly);
    assert.equal(runs(), before, 'unread workspace tooling must not repeat the bundled writer');
    const annotated = await render(shared, 'export const value: number = 1;', workspace);
    assert.equal(runs(), before, 'a type annotation on an imported Protocol input preserves its runtime');
    const changedTitle = await render(cli, 'export const title = "runtime change";', annotated);
    assert.deepEqual(new Map(changedTitle.files), expected('runtime change'));
    const imported = await render(shared, 'export const value = 2;', changedTitle);
    assert.equal(runs(), before + 2, 'a generator import must invalidate the result');
    const manifest = await render(design, 'export const title = "updated";', imported);
    assert.deepEqual(new Map(manifest.files), expected('updated'));
    assert.equal(runs(), before + 3);
    await render('pnpm-lock.yaml', 'lockfileVersion: "9.0"\n# changed', manifest);
    assert.equal(runs(), before + 4, 'a dependency lock change must invalidate the result');
    const linkedSpec = await render(design, 'export { title } from "./view.test.ts";', manifest);
    assert.deepEqual(new Map(linkedSpec.files), expected('fixture'));
    const consumed = await render(spec, 'export const title = "consumed";', linkedSpec);
    assert.deepEqual(new Map(consumed.files), expected('consumed'));
    return;
  }
  const initial = await render(shared, 'export const value = 1;');
  assert.deepEqual(initial.files, []);
  const cache = fs.readFileSync(log + '.cache', 'utf8');
  assert.ok(cache, 'multi-plugin inspectors should share compiled code for the render');
  assert.equal(fs.existsSync(cache), false, 'the completed render must release its compile cache');
  const first = await render('apps/cli/src/unrelated.ts', 'export const unrelated = 1;', initial);
  assert.deepEqual(first.files, []);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1,
    'a CLI import used only by a standalone test helper must not repeat the bundled writer');
  const trace = log + '.trace';
  const originalTrace = process.env.GIT_TRACE2_EVENT;
  const unrelatedRetry = async (previous, value) => {
    let result;
    try {
      process.env.GIT_TRACE2_EVENT = trace;
      result = await render('apps/cli/src/unrelated.ts', `export const unrelated = ${value};`, previous);
    } finally {
      if (originalTrace === undefined) delete process.env.GIT_TRACE2_EVENT;
      else process.env.GIT_TRACE2_EVENT = originalTrace;
    }
    const reads = fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(event => event.event === 'start' && event.argv[1] === 'cat-file');
    assert.equal(reads.length, 0, 'unrelated source edits must not reread the plugin graph');
    return result;
  };
  const second = await unrelatedRetry(first, 2);
  assert.deepEqual(second.files, []);
  const literal = await render('apps/cli/src/banner.ts', '// banner', second);
  assert.deepEqual(new Map(literal.files), expected('initial// banner'));
  write('apps/cli/src/banner.ts', '');
  git('add', 'apps/cli/src/banner.ts');
  const cliChange = await render(cli, 'export const title = "updated by CLI";', second);
  assert.deepEqual(new Map(cliChange.files), expected('updated by CLI'));
  const warm = await unrelatedRetry(cliChange, 3);
  assert.deepEqual(new Map(warm.files), expected('updated by CLI'));
  write(cli, 'export const title = "initial";');
  git('add', cli);
  const changed = await render(design, 'export const title = "latest";', initial);
  assert.deepEqual(new Map(changed.files), expected('latest'));
  const next = await render(design, 'export const title = "next";', changed);
  assert.deepEqual(new Map(next.files), expected('next'));
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'),
    Array(5).fill('plugins-design,plugins-peer,plugins-reader'));
  const declaration = await render(placement, 'export type Id = "updated";', next);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 5,
    'a rolling Protocol declaration outside the import graph must not repeat the bundled writer');
  const unrelated = await render(suite, 'export const title = "unrelated";', declaration);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 5,
    'a captured E2E suite outside the import graph must not repeat the bundled writer');
  const harnessChange = await render(harness, 'export const title = "from harness";', unrelated);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 5,
    'editing the unrelated test launcher must not repeat the bundled writer');
  const helperChange = await render(helper, 'export const title = "from helper";', harnessChange);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 5,
    'an unreferenced test helper must not repeat the bundled writer');
  const reader = await render(design, 'export { title } from "../../../tests/suites/core-e2e/accountSignOut.sharedWork.live.mjs";', helperChange);
  assert.deepEqual(new Map(reader.files), expected('unrelated'));
  const reached = await render(suite, 'export const title = "imported";', reader);
  assert.deepEqual(new Map(reached.files), expected('imported'));
  const linked = await render(suite, 'export { title } from "../../scripts/run-extended-db-docker.mjs";', reached);
  assert.deepEqual(new Map(linked.files), expected('from harness'));
  const updated = await render(harness, 'export const title = "updated harness";', linked);
  assert.deepEqual(new Map(updated.files), expected('updated harness'));
  const usingHelper = await render(harness, 'export { title } from "../src/testkit/auth.ts";', updated);
  assert.deepEqual(new Map(usingHelper.files), expected('from helper'));
  const changedHelper = await render(helper, 'export const title = "new helper";', usingHelper);
  assert.deepEqual(new Map(changedHelper.files), expected('new helper'));
});

test('bundled product render cleanup preserves the renderer verdict', async t => {
  const input = 'packages/plugins/design/src/manifest.ts';
  const output = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const peer = 'packages/plugins/peer/src/manifest.ts';
  const { BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH } =
    await import('../../packages/cli-common/bundledPluginPublicationPolicy.mjs');
  const failurePath = 'apps/cli/' + BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH;
  const { repo, tree } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts': 'export {};',
    [input]: 'export {};',
    [output]: '{}',
    'packages/plugins/peer/package.json': '{"name":"@happier-dev/plugins-peer"}',
    'apps/cli/assets/bundled-plugin-manifests/peer.json': '{}',
    [peer]: 'export {};',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      ${checkCapturedCliTools()}
      import { mkdirSync, writeFileSync } from 'node:fs';
      import { dirname } from 'node:path';
      writeFileSync(process.env.RENDER_TEST_SCRATCH, dirname(process.env.NODE_COMPILE_CACHE));
      if (process.env.RENDER_TEST_REFUSAL !== '1') {
        writeFileSync(${JSON.stringify(output)}, '{"projected":true}');
      } else {
        const failurePath = ${JSON.stringify(failurePath)};
        mkdirSync(dirname(failurePath), { recursive: true });
        writeFileSync(failurePath, JSON.stringify([{
          packageName: '@happier-dev/plugins-design', pluginId: 'happier.design',
          diagnostic: { code: 'plugin_manifest_invalid', message: 'A capability is missing' },
        }]));
        console.error('ExperimentalWarning: stripTypeScriptTypes');
        process.exitCode = 1;
      }
    `,
  });
  const { renderBundledProductOutputs, recordedGeneratedInputsChanged } = await import('./commitTreeEntryLoads.mjs');
  const scratchMarker = path.join(repo, 'render-scratch');
  const remove = fs.promises.rm;
  const cleanup = t.mock.method(fs.promises, 'rm', async (directory, options) => {
    if (fs.existsSync(scratchMarker) && directory === fs.readFileSync(scratchMarker, 'utf8')) {
      throw Object.assign(new Error('fixture bytecode directory still contains a cache write'), { code: 'ENOTEMPTY' });
    }
    return await remove(directory, options);
  });
  syncBuiltinESMExports();
  t.after(() => { cleanup.mock.restore(); syncBuiltinESMExports(); });
  const warnings = t.mock.method(console, 'error');
  let inputs;
  const render = refusal => renderBundledProductOutputs({ repo, base: tree, tree, paths: [input, peer],
    env: { ...process.env, P03_COMMIT_TREE_WORK_DIR: repo, RENDER_TEST_SCRATCH: scratchMarker, RENDER_TEST_REFUSAL: refusal ? '1' : '0' },
    recordRefusedInputs: paths => { inputs = paths; } });
  let result;
  await assert.doesNotReject(async () => { result = await render(false); });
  const projected = new Map(result.files).get(output);
  assert.deepEqual(JSON.parse(Buffer.from(projected, 'base64').toString('utf8')), { projected: true });
  await assert.rejects(render(true),
    /@happier-dev\/plugins-design \(plugin_manifest_invalid\): A capability is missing/u);
  assert.equal(warnings.mock.calls.filter(({ arguments: [message] }) =>
    String(message).includes('fixture bytecode directory still contains a cache write')).length, 2);
  assert.ok(inputs?.length, 'a repeated plugin refusal can settle across an unrelated parent move');
  assert.equal(recordedGeneratedInputsChanged(inputs, [input]), true);
  assert.equal(recordedGeneratedInputsChanged(inputs, ['apps/docs/content/docs/plugins/ui/react-native.mdx']), false);
});

test('standalone bundled translations retain CLI sources without copying release archives', async t => {
  const translations = 'apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts';
  const { repo, tree } = miniatureRevision(t, {
    ...cliToolFiles(),
    'apps/cli/package.json': '{"name":"@fixture/cli","type":"module"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      ${checkCapturedCliTools()}
      import { writeFileSync } from 'node:fs';
      if (!process.argv.includes('--write-commit-translations')) throw new Error('expected translation publication');
      writeFileSync(${JSON.stringify(translations)}, 'projected');
    `,
    [translations]: 'old',
  });
  const { renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  const result = await renderRuntimeGeneratedOutputs({ repo, base: tree, tree, paths: [translations], env: process.env });
  assert.deepEqual(result.files, [[translations, 'projected']]);
  assert.ok(result.inputs.includes('apps/cli'));
});
