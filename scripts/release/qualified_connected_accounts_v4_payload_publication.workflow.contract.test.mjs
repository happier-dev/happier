import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import YAML from 'yaml';

const binaryWorkflowPath = new URL(
  '../../.github/workflows/release.yml',
  import.meta.url,
);
const npmWorkflowPath = new URL(
  '../../.github/workflows/release-npm.yml',
  import.meta.url,
);

function findStep(job, name) {
  return job?.steps?.find((step) => step.name === name);
}

function assertPayloadAdmissionStep(step, expectedChannelExpression) {
  assert.ok(step, 'expected Qualified V4 payload publication admission step');
  assert.equal(step.env?.RELEASE_CHANNEL, expectedChannelExpression);
  const source = String(step.run ?? '');
  assert.match(
    source,
    /stable\) deploy_environment="production"[\s\S]*preview\|dev\) deploy_environment="preview"/,
  );
  assert.match(
    source,
    /deploy\/\$\{deploy_environment\}\/server/,
  );
  assert.match(
    source,
    /qualified-connected-accounts-v4-activation-admission\.mjs[\s\S]*--admission-kind payload-publication/,
  );
  assert.match(source, /--baseline-ref "\$baseline_ref"/);
}

function assertPayloadAdmissionInvocation(step, expectedChannelExpression, {
  candidateRef,
  candidateSha,
}) {
  assert.ok(step, 'expected Qualified V4 payload publication admission step');
  assert.equal(step.env?.RELEASE_CHANNEL, expectedChannelExpression);
  const source = String(step.run ?? '');
  assert.match(
    source,
    /node scripts\/pipeline\/release\/admit-qualified-v4-npm-cli-payload\.mjs/,
  );
  assert.match(source, new RegExp(`--source-ref ${candidateRef}`));
  if (candidateSha) {
    assert.equal(step.env?.SOURCE_SHA, candidateSha);
    assert.match(source, /--source-sha "\$SOURCE_SHA"/);
  } else {
    assert.doesNotMatch(source, /--source-sha/);
  }
  assert.doesNotMatch(source, /\b(?:case|git|baseline_ref|deploy_environment)\b/);
}

test('CLI publication and rolling promotion consume the distinct secret-free Qualified V4 admission', async () => {
  const { jobs } = YAML.parse(await readFile(binaryWorkflowPath, 'utf8'));
  const admission = jobs.cli_node_admit_publication;
  const publication = jobs.cli_node_publish_or_promote;
  const step = findStep(admission, 'Admit Qualified V4 CLI payload publication');
  assertPayloadAdmissionStep(step, '${{ fromJSON(needs.admit_cli_graph_node.outputs.request).channel }}');
  assert.match(step.run, /git update-ref "\$candidate_ref" FETCH_HEAD/);
  assert.match(step.run, /--candidate-ref "\$candidate_ref"/);
  assert.equal(admission.environment, undefined);
  assert.doesNotMatch(JSON.stringify(admission), /secrets\.|create-github-app-token|MINISIGN/);
  assert.ok(admission.needs.includes('admit_cli_graph_node'));
  assert.ok(publication.needs.includes('cli_node_admit_publication'));
  assert.match(admission.if, /cli:publish.*cli:promote/);
});

test('npm CLI publication checks the deployed server baseline only at final publication', async () => {
  const workflow = YAML.parse(await readFile(npmWorkflowPath, 'utf8'));
  const release = workflow.jobs?.release;
  const publishCli = workflow.jobs?.['publish-cli'];
  const admission = findStep(
    release,
    'Admit Qualified V4 npm CLI payload publication',
  );
  assert.equal(admission, undefined, 'packing must not acquire a stale deployed-server admission');

  const finalAdmission = findStep(
    publishCli,
    'Re-admit Qualified V4 npm CLI payload publication',
  );
  assertPayloadAdmissionInvocation(finalAdmission, '${{ inputs.channel }}', {
    candidateRef: 'refs/qualified-v4-payload-candidate',
    candidateSha: '${{ needs.release.outputs.sha }}',
  });
  const finalSource = String(finalAdmission.run ?? '');
  assert.ok(
    publishCli.steps.indexOf(finalAdmission)
      < publishCli.steps.findIndex((step) => step.name === 'npm publish (cli tarball) (pipeline)'),
    'the deployed-server baseline must be re-read immediately before npm publication',
  );
});
