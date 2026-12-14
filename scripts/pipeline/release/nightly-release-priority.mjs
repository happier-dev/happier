export async function checkNightlyReleasePriority({ github, context, core, devEntry }) {
  if (devEntry && context.eventName === 'workflow_dispatch') {
    core.setOutput('admitted', 'true');
    return;
  }
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo, workflow_id: 'release.yml', status: 'in_progress', per_page: 1,
    ...(devEntry ? { event: 'workflow_dispatch' } : {}),
  });
  const admitted = data.total_count === 0;
  core.setOutput('admitted', String(admitted));
  if (!admitted) core.notice('Nightly skipped: a release is in progress. The next nightly can retry.');
}
