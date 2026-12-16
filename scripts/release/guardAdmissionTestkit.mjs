// Conservative Boolean proof for GitHub workflow admission contracts.
export function everyTruthyPathRequires(expression, requiredAtom) {
  let text = String(expression).replace(/^\s*\$\{\{|\}\}\s*$/g, '').trim();
  if (requiredAtom(text)) return true;
  const split = (operator) => {
    let depth = 0;
    let quote = null;
    const parts = [];
    let start = 0;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (quote) {
        if (character === quote && text[index + 1] === quote) { index += 1; continue; }
        if (character === quote) quote = null;
        continue;
      }
      if (character === "'" || character === '"') { quote = character; continue; }
      if (character === '(') depth += 1;
      if (character === ')') depth -= 1;
      if (depth === 0 && text.slice(index, index + operator.length) === operator) {
        parts.push(text.slice(start, index));
        start = index + operator.length;
        index += operator.length - 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  };
  for (const [operator, combine] of [['||', 'every'], ['&&', 'some']]) {
    const parts = split(operator);
    if (parts.length > 1) return parts[combine]((part) => everyTruthyPathRequires(part, requiredAtom));
  }
  if (text.startsWith('(') && text.endsWith(')')) {
    text = text.slice(1, -1);
    return everyTruthyPathRequires(text, requiredAtom);
  }
  return requiredAtom(text);
}

// Expected GitHub-owned admission contexts. The contracts prove every listed
// caller path requires its own actor admission before reaching the child.
export function hasCliNodeAdmission(job) {
  const steps = job.steps ?? [];
  const checkout = steps.findIndex(step => step.uses?.startsWith('actions/checkout@')
    && step.with?.repository === '${{ job.workflow_repository }}'
    && step.with?.ref === '${{ job.workflow_sha }}' && step.with?.['persist-credentials'] === false);
  const admission = steps.findIndex(step => step.if === undefined && step['continue-on-error'] !== true
    && step.run === 'node scripts/pipeline/release/run-release-operation.mjs --admit-node'
    && step.env?.WORKFLOW_REF === '${{ job.workflow_ref }}'
    && step.env?.WORKFLOW_REPOSITORY === '${{ job.workflow_repository }}'
    && step.env?.CONTROL_SHA === '${{ job.workflow_sha }}');
  return checkout >= 0 && admission > checkout && job['continue-on-error'] !== true
    && !/secrets\s*(?:\.|\[)/.test(JSON.stringify(job));
}

export function inheritedCallerAdmission(file, workflows = {}) {
  const callers = {
    'build-tauri.yml': ['release.yml', 'promote-ui.yml'],
    'build-ui-mobile-local.yml': ['release.yml', 'promote-ui.yml'],
    'publish-docker.yml': ['release.yml', 'promote-ui.yml', 'promote-server.yml'],
    'publish-server-runtime.yml': ['release.yml', 'promote-server.yml'],
    'deploy.yml': ['deploy-on-deploy-branch.yml'],
    'tests.yml': ['release.yml', ...['providers-contracts.yml', 'tests-dispatch.yml'].filter(caller => workflows[caller]?.jobs?.release_actor_guard)],
  }[file] ?? ['release.yml'];
  const releaseRefs = ["refs/heads/v0.3", "refs/heads/dev", "refs/heads/preview", "refs/heads/main"];
  const deployRefs = ["refs/heads/deploy/preview/ui", "refs/heads/deploy/preview/server", "refs/heads/deploy/preview/website", "refs/heads/deploy/preview/docs", "refs/heads/deploy/production/ui", "refs/heads/deploy/production/server", "refs/heads/deploy/production/website", "refs/heads/deploy/production/docs"];
  let rootAdmission = '((github.event_name == \'workflow_dispatch\' && contains(fromJSON(\'["refs/heads/v0.3","refs/heads/dev","refs/heads/preview","refs/heads/main"]\'), github.ref)) || (github.event_name == \'schedule\' && github.ref == \'refs/heads/dev\')) && github.triggering_actor == github.actor && github.workflow_ref == format(\'{0}/.github/workflows/release.yml@{1}\', github.repository, github.ref)';
  if (['release-channel.yml', 'release-channel-plan.yml', 'publish-hstack-binaries.yml', 'publish-runner-binaries.yml', 'publish-server-runtime.yml', 'publish-ui-web.yml', 'publish-docker.yml', 'release-npm.yml', 'publish-github-release.yml', 'tests.yml', 'release-source-validation.yml', 'release-verify.yml'].includes(file)) rootAdmission = `((${rootAdmission}) || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/v0.3' && github.triggering_actor == github.actor && github.workflow_ref == format('{0}/.github/workflows/nightly-alpha.yml@{1}', github.repository, github.ref)))`;
  return callers.map(caller => caller === 'release.yml' ? `${String(JSON.stringify(workflows[file])).includes("github.repository == 'happier-dev/happier'") ? "github.repository == 'happier-dev/happier' && " : ''}${rootAdmission}` : `${caller === 'release.yml' && String(JSON.stringify(workflows[file])).includes("github.repository == 'happier-dev/happier'") ? "github.repository == 'happier-dev/happier' && " : ''}github.event_name == '${caller === 'deploy-on-deploy-branch.yml' ? 'push' : 'workflow_dispatch'}' && ${caller === 'release.yml' ? 'github.triggering_actor == github.actor && ' : ''}github.workflow_ref == format('{0}/.github/workflows/${caller}@{1}', github.repository, github.ref) && contains(fromJSON('${JSON.stringify(caller === 'deploy-on-deploy-branch.yml' ? deployRefs : releaseRefs)}'), github.ref)`)
    .map(clause => callers.length > 1 ? `(${clause})` : clause).join(' || ');
}
