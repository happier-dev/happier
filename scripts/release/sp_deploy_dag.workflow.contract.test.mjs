import assert from 'node:assert/strict';
import test from 'node:test';
import { planGraph } from '../pipeline/release/release-graph.mjs';

const request = {
  environment: 'production',
  deployTargets: ['server'],
  bumpPlan: { deploy_server_needed: true, publish_docker_relay: true },
};
const index = (request) => new Map(planGraph(request).map((node) => [node.id, node]));

test('server deployment depends on the verified immutable runtime and its own exact images', () => {
  const graph = index(request);
  assert.deepEqual(graph.get('docker:hosted-server').deps, ['server:validate', 'issues:snapshot']);
  assert.deepEqual(graph.get('docker:publish-relay').deps, ['server:validate', 'issues:snapshot']);
  assert.ok(!graph.has('docker:publish-dev-box'));
  assert.deepEqual(graph.get('deploy:ref-server').deps, ['docker:hosted-server', 'issues:snapshot']);
  assert.deepEqual(graph.get('deploy:server').deps, ['deploy:ref-server', 'docker:hosted-server', 'issues:snapshot']);
  assert.deepEqual(graph.get('deploy:verify-server').deps, ['deploy:server', 'issues:snapshot']);
  assert.ok(graph.get('terminal:main').deps.includes('deploy:verify-server'));
  assert.ok(!graph.has('npm:publish'));
});

test('a resumed legacy release uses its accepted server version and skips a completed deploy', () => {
  const resumed = {
    ...request, deployTargets: [],
    resumeVersions: { server: '1.2.2' }, resumeRollingComplete: { server: true },
    bumpPlan: { resume_deploy_server_requested: true },
  };
  const graph = index(resumed);
  assert.ok(graph.has('deploy:server'));
  assert.ok(!graph.has('server:promote'));
  assert.ok(!graph.has('server:build-linux-x64'));
  assert.ok(!index({ ...resumed, bumpPlan: { ...resumed.bumpPlan, resume_deploy_server_complete: true } }).has('deploy:server'));
});
