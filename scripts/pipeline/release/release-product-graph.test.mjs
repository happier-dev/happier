import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { admitNodeDispatch, projectNodeDispatch, runReleaseOperation } from './run-release-operation.mjs';

const repository = 'happier-dev/happier';
const sourceSha = 'a'.repeat(40);
const controlSha = 'b'.repeat(40);
const version = '0.3.0-alpha.218';
const request = {
  sourceSha, controlSha, parentRunId: '720', repository, version, baseVersion: '0.3.0',
  environment: 'alpha', selected: true, plannedSourceSha: sourceSha, validatedSourceSha: sourceSha,
  ciResult: 'success', checksProfile: 'full', mutagenResult: 'success', dryRun: false,
  risks: { mysqlContract: false, platformServices: false, trustRoots: false },
  gates: { mysql: 'success', platform: 'success', trustRoots: 'skipped' },
};
const github = {
  GITHUB_REPOSITORY: repository,
  WORKFLOW_REPOSITORY: repository,
  WORKFLOW_REF: `${repository}/.github/workflows/release.yml@refs/heads/v0.3`,
  CONTROL_SHA: controlSha,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: 'happier-release-bot[bot]',
  GITHUB_TRIGGERING_ACTOR: 'happier-release-bot[bot]',
};
const outcome = { sourceSha, version };

test('Runner-only resume promotes its verified immutable candidate without rebuilding', async () => {
  const dispatched = [];
  const runner = { ...request, product: 'runner', publishRunner: true, verifiedImmutable: outcome };
  const results = await runReleaseOperation(runner, {
    execute: async (node, input, onRun) => {
      const admitted = admitNodeDispatch(projectNodeDispatch(node, input), github);
      dispatched.push(admitted.node);
      await onRun({ id: 721 + dispatched.length });
      return outcome;
    },
  });
  assert.deepEqual(dispatched, ['runner:promote']);
  assert.deepEqual(results['runner:verify'], outcome);
});

test('Runner rolling refuses a verified result from another source and missing signed Mutagen evidence', () => {
  const runner = { ...request, product: 'runner', publishRunner: true, verifiedImmutable: outcome };
  const dispatch = (input) => projectNodeDispatch({ id: 'runner:promote' }, { ...runner, ...input });
  assert.equal(admitNodeDispatch(dispatch(), github).node, 'runner:promote');
  assert.throws(() => admitNodeDispatch(dispatch({ verifiedImmutable: { ...outcome, sourceSha: controlSha } }), github),
    /verified immutable result/);
  assert.throws(() => admitNodeDispatch(dispatch({ mutagenResult: 'failure' }), github), /signed Mutagen/);
  assert.throws(() => admitNodeDispatch(dispatch({ phase: 'unknown' }), github), /phase must be candidate or promote/);
});

test('web-only publication reaches rolling without the native gate or other products', async () => {
  const dispatched = [];
  await runReleaseOperation({ ...request, product: 'ui-web', mutagenResult: 'skipped' }, {
    execute: async (node, input, onRun) => {
      const admitted = admitNodeDispatch(projectNodeDispatch(node, input), github);
      dispatched.push(admitted.node);
      await onRun({ id: 721 + dispatched.length });
      return outcome;
    },
  });
  assert.deepEqual(dispatched, ['ui-web:build', 'ui-web:publish', 'ui-web:verify', 'ui-web:promote']);
});

test('channel and server promotion use the graph in place of publisher workflow calls', async () => {
  const retired = /publish-(server-runtime|hstack-binaries|runner-binaries|ui-web)\.yml$/u;
  for (const name of ['release', 'release-channel', 'promote-server']) {
    const file = new URL(`../../../.github/workflows/${name}.yml`, import.meta.url);
    const { jobs } = parse(await readFile(file, 'utf8'));
    assert.deepEqual(Object.keys(jobs).filter((id) => retired.test(jobs[id].uses ?? '')), [], name);
  }
});


for (const rejection of ['wrong source', 'missing checksum signature']) {
  test(`Runner immutable verification refuses ${rejection}`, () => {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const verification = spawnSync(process.execPath, [
    '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      import { executeReleaseNode } from './scripts/pipeline/release/release-node.mjs';
      import { resolveImmutableCandidateIdentity } from './scripts/pipeline/release/lib/immutable-release-candidate.mjs';
      const request = ${JSON.stringify({ node: 'runner:verify', sourceSha, repository, version, channel: 'alpha' })};
      const identity = resolveImmutableCandidateIdentity({ product: 'runner', version: request.version });
      const env = { GH_TOKEN: 'synthetic-release-read-token' };
      if (${JSON.stringify(rejection)} === 'wrong source') {
        globalThis.fetch = async (url) => {
          if (url.includes('/releases/tags/')) return Response.json({ draft: false });
          assert.match(url, /git\\/ref\\/tags\\//);
          return Response.json({ object: { type: 'commit', sha: '${controlSha}' } });
        };
        await assert.rejects(executeReleaseNode(request, env, async () => assert.fail('wrong source reached download')),
          /does not identify the candidate source SHA/);
      } else {
        globalThis.fetch = async (url) => url.includes('/releases/tags/') ? Response.json({ draft: false })
          : Response.json({ object: { type: 'commit', sha: request.sourceSha } });
        await assert.rejects(executeReleaseNode(request, env, async (repository, tag, directory) => {
          assert.equal(repository, request.repository);
          assert.equal(tag, identity.sourceTag);
          await writeFile(join(directory, identity.checksumsName), '');
        }), /missing .* Minisign signature/);
      }
    `,
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(verification.status, 0, verification.stderr || verification.error?.message);
  });
}
