import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { planGraph } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { admitNodeDispatch, projectNodeDispatch } from './run-release-operation.mjs';

const sourceSha = 'a'.repeat(40);
const controlSha = 'c'.repeat(40);
const repository = 'happier-dev/happier';
const releaseApp = 'happier-release-bot[bot]';
const github = {
  GITHUB_REPOSITORY: repository,
  WORKFLOW_REPOSITORY: repository,
  WORKFLOW_REF: `${repository}/.github/workflows/release.yml@refs/heads/v0.3`,
  CONTROL_SHA: controlSha,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_ACTOR: releaseApp,
  GITHUB_TRIGGERING_ACTOR: releaseApp,
};
const digest = 'b'.repeat(64);
const request = (product) => ({ selected: true, product, sourceSha, version: 'deploy', environment: 'production', controlSha, parentRunId: '42' });

test('server and UI carry their exact digest results independently to protected deployment', async () => {
  const { projectDeployNodeRequest } = await import('./release-deploy-node.mjs');
  const planned = (product) => planGraph(request(product)).map(({ id }) => id);
  assert.deepEqual(planned('hosted-ui'), ['hosted-ui:image', 'hosted-ui:deploy']);
  assert.deepEqual(planned('hosted-server'), ['hosted-server:image', 'hosted-server:deploy']);
  const images = { ui: `ghcr.io/happier-dev/webapp:stable-${sourceSha.slice(0, 7)}@sha256:${digest}` };
  const [server, ui] = await Promise.allSettled(['hosted-server', 'hosted-ui'].map((product) =>
    runRelease(request(product), {
      async execute(node, args) {
        if (node.phase === 'image') {
          if (product === 'hosted-server') throw new Error('registry refused relay');
          return { sourceSha, version: 'deploy', images };
        }
        const deployment = projectDeployNodeRequest(node, args);
        const dispatch = projectNodeDispatch(node, { ...args, delivery: deployment });
        const admitted = admitNodeDispatch(dispatch, github);
        assert.equal(admitted.sourceSha, sourceSha);
        assert.deepEqual(admitted.delivery, { images, component: 'ui', environment: 'production' });
        return { sourceSha, version: 'deploy' };
      },
    })));
  assert.equal(server.status, 'rejected');
  assert.match(server.reason.message, /registry refused relay/u);
  assert.equal(ui.status, 'fulfilled');
  const deploy = planGraph(request('hosted-ui'))[1];
  assert.throws(() => projectDeployNodeRequest(deploy, {
    ...request('hosted-ui'), dependencies: { 'hosted-ui:image': { sourceSha, images: { ui: 'ghcr.io/happier-dev/webapp:latest' } } },
  }), /exact digest/u);
});

test('Docs and Website use independently selected graph arms', async () => {
  assert.deepEqual(planGraph(request('docs')).map(({ id }) => id), ['docs:deploy']);
  const root = await readFile(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
  const channel = await readFile(new URL('../../../.github/workflows/release-channel.yml', import.meta.url), 'utf8');
  const docs = root.match(/\n  release_node_docs:[^]*?(?=\n  [a-z_]+:|$)/u)?.[0];
  assert.match(docs ?? '', /docs:deploy[^]*uses: .*promote-docs\.yml/u);
  assert.doesNotMatch(docs ?? '', /website/u);
  assert.doesNotMatch(channel, /uses: .*promote-(docs|website)\.yml/u);
});
