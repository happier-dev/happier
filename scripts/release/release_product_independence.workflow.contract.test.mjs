import assert from 'node:assert/strict';
import test from 'node:test';
import { planGraph } from '../pipeline/release/release-graph.mjs';

const index = (admitted) => new Map(planGraph(admitted).map((node) => [node.id, node]));

test('hosted web requires its own verified candidate, and native-only publication has no web deployment', () => {
  const options = { environment: 'production', uiExpoAction: 'full', deployTargets: ['ui'] };
  const native = index(options);
  assert.ok(native.has('mobile:publish-ota'));
  assert.ok(!native.has('deploy:ui'));
  const withWeb = index({ ...options, bumpPlan: { publish_ui_web_needed: true } });
  assert.deepEqual(withWeb.get('docker:hosted-ui').deps, ['ui-web:validate', 'issues:snapshot']);
  assert.deepEqual(withWeb.get('deploy:ui').deps, ['deploy:ref-ui', 'docker:hosted-ui', 'issues:snapshot']);
  assert.ok(!withWeb.has('deploy:server'));
});

test('dev retains its selected Docker products and leaves standard targets alone', () => {
  const dev = index({
    environment: 'dev', deployTargets: ['cli', 'website', 'docs'],
    bumpPlan: { deploy_website_needed: 'true', resume_deploy_docs_requested: 'true' },
  });
  assert.deepEqual(dev.get('docker:publish-dev-box').products, ['cli']);
  assert.ok(!dev.has('docker:publish-relay'));
  assert.ok(![...dev.keys()].some((id) => /^(?:deploy:|terminal:main|terminal:latest)|^homebrew:publish$/u.test(id)));
});

test('a saved aggregate Docker node resumes with its recorded image selection', () => {
  const [node] = planGraph({ environment: 'dev', resumeDockerProducts: ['cli'] }, {
    resumeNodeIds: ['docker:publish'],
  });
  assert.equal(node.id, 'docker:publish');
  assert.deepEqual(node.products, ['cli']);
  assert.deepEqual(node.deps, []);
});
