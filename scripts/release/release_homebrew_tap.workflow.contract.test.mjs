import assert from 'node:assert/strict';
import test from 'node:test';
import { planGraph } from '../pipeline/release/release-graph.mjs';

const admitted = { environment: 'production', bumpPlan: { publish_cli_binaries: true, publish_cli: true } };
const index = (admitted) => new Map(planGraph(admitted).map((node) => [node.id, node]));

test('stable Homebrew follows CLI rolling promotion and completes before local channel promotion', () => {
  const graph = index(admitted);
  assert.deepEqual(graph.get('homebrew:publish').deps, ['cli:promote']);
  assert.ok(graph.get('terminal:main').deps.includes('homebrew:publish'));
  for (const environment of ['dev', 'preview']) assert.ok(!index({ ...admitted, environment }).has('homebrew:publish'));
});

test('a stable release with an already promoted CLI can still publish its formula', () => {
  const graph = index({ ...admitted, resumeVersions: { cli: '1.2.3' }, resumeRollingComplete: { cli: true } });
  assert.ok(graph.has('homebrew:publish'));
  assert.ok(!graph.has('cli:promote'));
});
