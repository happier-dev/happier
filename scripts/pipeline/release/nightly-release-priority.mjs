export async function checkNightlyReleasePriority({ github, context, core, devEntry }) {
  if (devEntry && context.eventName === 'workflow_dispatch') {
    core.setOutput('admitted', 'true');
    return;
  }
  const query = {
    ...context.repo, workflow_id: 'release.yml', status: 'in_progress', per_page: 100,
    ...(devEntry ? { event: 'workflow_dispatch' } : {}),
  };
  let admitted = true;
  for (let page = 1; ; page += 1) {
    const { data: { workflow_runs: runs } } = await github.rest.actions.listWorkflowRuns({ ...query, page });
    if (runs.some((run) => !run.display_title?.startsWith('RELEASE node ('))) {
      admitted = false;
      break;
    }
    if (runs.length < query.per_page) break;
  }
  core.setOutput('admitted', String(admitted));
  if (!admitted) core.notice('Nightly skipped: a release is in progress. The next nightly can retry.');
}
