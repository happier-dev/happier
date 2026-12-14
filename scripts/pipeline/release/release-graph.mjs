import { resolvePackagePublicationTargets } from './resolve-bump-plan.mjs';
import { CLI_BINARY_TARGETS } from '../../../packages/cli-common/src/componentArtifacts/targets.ts';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';

const windows = { id: 'shared:windows-launcher', placement: 'windows', trusted: false, deps: [], build: true };
const armPty = { id: 'cli:linux-arm64-pty', placement: 'linux-arm64', trusted: false, deps: [], build: true };
const builds = CLI_BINARY_TARGETS.map(({ os, arch }) => {
  const target = `${os}-${arch}`;
  return {
    id: `cli:build-${target}`, placement: 'linux-untrusted', trusted: false, build: true, target,
    deps: os === 'windows' ? [windows.id] : target === 'linux-arm64' ? [armPty.id] : [],
  };
});
const darwin = builds.filter(({ target }) => target.startsWith('darwin-'));
const sign = { id: 'cli:sign-darwin', placement: 'darwin', trusted: true, deps: darwin.map(({ id }) => id) };
const publish = {
  id: 'cli:publish', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true,
  deps: [...builds.filter((node) => !darwin.includes(node)).map(({ id }) => id), sign.id],
};
const verify = { id: 'cli:verify', placement: 'linux-release-shared', trusted: true, deps: [publish.id] };
const validate = { id: 'cli:validate', placement: 'release-verify', workflow: 'release-verify.yml', trusted: true, deps: [verify.id] };
const promote = { id: 'cli:promote', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true, deps: [validate.id] };
const npm = { id: 'npm:publish', placement: 'npm-oidc', trusted: true, deps: [windows.id, validate.id] };
const snapshot = { id: 'issues:snapshot', placement: 'issues', trusted: true, deps: [] };
const main = { id: 'terminal:main', placement: 'linux-release-shared', trusted: true, deps: [promote.id, npm.id] };
const latest = { id: 'terminal:latest', placement: 'linux-release-shared', trusted: true, deps: [main.id] };
const issues = { id: 'terminal:issues', placement: 'issues', trusted: true, deps: [main.id, snapshot.id] };

export const RELEASE_NODES = Object.freeze([
  windows, armPty, ...builds, sign, publish, verify, validate, promote, npm, snapshot, main, latest, issues,
].map((node) => Object.freeze({ ...node, deps: Object.freeze(node.deps) })));

const enabled = (value) => value === true || value === 'true';

export function planGraph(admitted, { dryRun = false, resumeNodeIds, requestedNodeIds } = {}) {
  const channel = normalizePublicReleaseChannel(admitted.environment);
  if (!channel) throw new Error('[release] unsupported graph channel');
  const dev = formatPublicReleaseChannel(channel) === 'dev';
  const facts = admitted.bumpPlan ?? {};
  const { publishCli } = resolvePackagePublicationTargets(admitted.deployTargets ?? []);
  const plansCli = dev || enabled(facts.publish_cli_binaries ?? publishCli) || Boolean(admitted.resumeCliVersion);
  const plansNpm = dev || enabled(facts.publish_cli ?? publishCli) || enabled(admitted.resumeNpmCli);
  const resumedIds = resumeNodeIds && new Set(resumeNodeIds);
  if (requestedNodeIds && !resumedIds) throw new Error('[release] --nodes requires a saved operation to resume');
  if (!resumedIds && !plansCli && !plansNpm) return [];
  const selected = RELEASE_NODES.filter((node) => {
    if (resumedIds) return resumedIds.has(node.id);
    if (dryRun) return node.build && (plansCli || node.id === windows.id);
    if (node.id === npm.id) return plansNpm && !enabled(admitted.resumeNpmComplete);
    if (node.id === promote.id && enabled(admitted.resumeCliRollingComplete)) return false;
    if (node.id === snapshot.id || node.id.startsWith('terminal:')) return !admitted.legacyTail && plansCli && channel === 'stable';
    return plansCli || node.id === windows.id || node.id === verify.id || node.id === validate.id;
  });
  const selectedIds = new Set(selected.map(({ id }) => id));
  if (resumedIds && selectedIds.size !== resumedIds.size) {
    throw new Error('[release] resume contains unknown node IDs');
  }
  const graph = selected.map((node) => ({
    ...node,
    deps: (node.id === publish.id ? [...node.deps, snapshot.id] : node.deps).filter((id) => selectedIds.has(id)),
    ...(node.id === npm.id ? { nonBlocking: dev, detach: dev || admitted.legacyTail === true } : {}),
  }));
  if (!requestedNodeIds) return graph;

  const byId = new Map(graph.map((node) => [node.id, node]));
  const selectedForResume = new Set();
  const include = (id) => {
    if (selectedForResume.has(id)) return;
    const node = byId.get(id);
    if (!node) throw new Error(`[release] node ${id} is outside the resumed operation`);
    selectedForResume.add(id);
    for (const dep of node.deps) include(dep);
  };
  for (const id of requestedNodeIds) include(id);
  return graph.map((node) => ({ ...node, selectedForResume: selectedForResume.has(node.id) }));
}
