import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { planGraph } from '../pipeline/release/release-graph.mjs';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

for (const [product, call, buildFile] of [
  ['stack', 'product_node_build_stack', 'release-build-stack'],
  ['runner', 'product_node_build_runner', 'release-build-runner'],
  ['server', 'product_node_build_server', 'release-build-server'],
  ['ui-web', 'product_node_build_ui_web', 'release-build-ui-web'],
]) {
  test(`${product}: the exact hosted build run feeds publication and verification`, () => {
    const graph = workflow('release').jobs;
    assert.equal(graph[call].uses, `./.github/workflows/${buildFile}.yml`);
    assert.equal(workflow(buildFile).on.workflow_dispatch, undefined);
    assert.match(graph[call].if, new RegExp(`${product}:build`));
    const nodes = planGraph({ product, selected: true, phase: 'candidate' });
    assert.deepEqual(nodes.map(node => node.phase), ['build', 'publish', 'verify']);
    assert.deepEqual(nodes[1].deps, [nodes[0].id]);
    assert.deepEqual(nodes[2].deps, [nodes[1].id, nodes[0].id]);
  });
}
