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
export function inheritedCallerAdmission(file, workflows = {}) {
  const callers = {
    'build-tauri.yml': ['release.yml', 'promote-ui.yml'],
    'build-ui-mobile-local.yml': ['release.yml', 'promote-ui.yml'],
    'publish-docker.yml': ['release.yml', 'promote-ui.yml', 'promote-server.yml'],
    'publish-server-runtime.yml': ['release.yml', 'promote-server.yml'],
    'deploy.yml': ['deploy-on-deploy-branch.yml'],
    'tests.yml': ['release.yml', ...['providers-contracts.yml', 'tests-dispatch.yml'].filter(caller => workflows[caller]?.jobs?.release_actor_guard)],
  }[file] ?? ['release.yml'];
  const scheduledDevConsumers = new Set(['publish-cli-binaries.yml', 'publish-hstack-binaries.yml', 'publish-server-runtime.yml', 'publish-ui-web.yml', 'build-tauri.yml', 'build-ui-mobile-local.yml', 'release-npm.yml', 'publish-docker.yml', 'publish-github-release.yml', 'tests.yml', 'publish-ui-mobile-dev.yml']);
  const releaseRefs = ["refs/heads/dev", "refs/heads/preview", "refs/heads/main"];
  const deployRefs = ["refs/heads/deploy/preview/ui", "refs/heads/deploy/preview/server", "refs/heads/deploy/preview/website", "refs/heads/deploy/preview/docs", "refs/heads/deploy/production/ui", "refs/heads/deploy/production/server", "refs/heads/deploy/production/website", "refs/heads/deploy/production/docs"];
  return callers.map(caller => {
    if (caller === 'release.yml' && file === 'release-channel.yml') return "github.repository == 'happier-dev/happier' && ((github.event_name == 'workflow_dispatch' && contains(fromJSON('[\"refs/heads/dev\",\"refs/heads/preview\",\"refs/heads/main\"]'), github.ref)) || (github.event_name == 'schedule' && github.ref == 'refs/heads/dev' && inputs.environment == 'dev')) && github.triggering_actor == github.actor && github.workflow_ref == format('{0}/.github/workflows/release.yml@{1}', github.repository, github.ref)";
    if (caller === 'release.yml' && scheduledDevConsumers.has(file)) return "github.repository == 'happier-dev/happier' && ((github.event_name == 'workflow_dispatch' && contains(fromJSON('[\"refs/heads/dev\",\"refs/heads/preview\",\"refs/heads/main\"]'), github.ref)) || (github.event_name == 'schedule' && github.ref == 'refs/heads/dev')) && github.triggering_actor == github.actor && github.workflow_ref == format('{0}/.github/workflows/release.yml@{1}', github.repository, github.ref)";
    return `${caller === 'release.yml' && String(JSON.stringify(workflows[file])).includes("github.repository == 'happier-dev/happier'") ? "github.repository == 'happier-dev/happier' && " : ''}github.event_name == '${caller === 'deploy-on-deploy-branch.yml' ? 'push' : 'workflow_dispatch'}' && ${caller === 'release.yml' ? 'github.triggering_actor == github.actor && ' : ''}github.workflow_ref == format('{0}/.github/workflows/${caller}@{1}', github.repository, github.ref) && contains(fromJSON('${JSON.stringify(caller === 'deploy-on-deploy-branch.yml' ? deployRefs : releaseRefs)}'), github.ref)`;
  })
    .map(clause => callers.length > 1 ? `(${clause})` : clause).join(' || ');
}
