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
export const RELEASE_PRODUCT_MANIFESTS = Object.freeze({
  cli: 'apps/cli/package.json',
  stack: 'apps/stack/package.json',
  server: 'apps/server/package.json',
  'ui-web': 'apps/ui/package.json',
});

const shared = (id, dep, options = {}) => ({ id, deps: [dep], placement: 'linux-release-shared', trusted: true, ...options });
const componentNodes = ['stack', 'server', 'ui-web'].flatMap((product) => {
  const build = { id: `${product}:build`, placement: 'linux-untrusted', trusted: false, build: true,
    deps: product === 'stack' ? [windows.id] : [] };
  const sign = product === 'ui-web' ? [] : [{
    id: `${product}:sign-darwin`, placement: 'darwin', trusted: true, deps: [build.id],
  }];
  return [
    build, ...sign,
    { ...shared(`${product}:publish`, build.id, { needsReleaseNotes: true }), deps: [build.id, ...sign.map(({ id }) => id)] },
    shared(`${product}:verify`, `${product}:publish`),
    { ...shared(`${product}:validate`, `${product}:verify`), placement: 'release-verify', workflow: 'release-verify.yml' },
    shared(`${product}:promote`, `${product}:validate`, { needsReleaseNotes: true }),
  ];
});

export const npmCandidateNodes = Object.freeze({ cli: validate.id, stack: 'stack:validate', server: 'server:validate' });
const npm = { id: 'npm:publish', placement: 'npm-oidc', trusted: true, deps: [windows.id, ...Object.values(npmCandidateNodes)] };
const snapshot = { id: 'issues:snapshot', placement: 'issues', trusted: true, deps: [] };
const main = { id: 'terminal:main', placement: 'linux-release-shared', trusted: true, deps: [validate.id, promote.id, ...componentNodes.filter(({ id }) => /:(validate|promote)$/u.test(id)).map(({ id }) => id), npm.id] };
const latest = { id: 'terminal:latest', placement: 'linux-release-shared', trusted: true, deps: [main.id] };
const issues = { id: 'terminal:issues', placement: 'issues', trusted: true, deps: [main.id, snapshot.id] };

export const RELEASE_NODES = Object.freeze([
  windows, armPty, ...builds, sign, publish, verify, validate, promote, ...componentNodes, npm, snapshot, main, latest, issues,
].map((node) => Object.freeze({ ...node, deps: Object.freeze(node.deps) })));

const enabled = (value) => value === true || value === 'true';

export function resolveReleaseGraphProducts(admitted, resumeNodeIds = admitted.resumeNodeIds) {
  const channel = normalizePublicReleaseChannel(admitted.environment);
  if (!channel) throw new Error('[release] unsupported graph channel');
  const dev = formatPublicReleaseChannel(channel) === 'dev';
  const facts = admitted.bumpPlan ?? {};
  const { resumeVersions: resumedVersions = {}, resumeRollingComplete: rollingComplete = {}, resumeNpmProducts = [] } = admitted;
  const npmProducts = {
    cli: dev || enabled(facts.publish_cli) || resumeNpmProducts.includes('cli'),
    stack: enabled(facts.npm_publish_stack_needed) || resumeNpmProducts.includes('stack'),
    server: enabled(facts.npm_publish_server_needed) || resumeNpmProducts.includes('server'),
  };
  if (resumeNodeIds?.includes(npm.id)) {
    // Pre-graph-expansion checkpoints omitted the product list for CLI npm.
    const recorded = admitted.resumeNpmProducts ?? ['cli'];
    for (const product of Object.keys(npmProducts)) npmProducts[product] = recorded.includes(product);
  }
  const publications = {
    cli: dev || enabled(facts.publish_cli_binaries),
    stack: enabled(facts.publish_stack ?? dev),
    server: enabled(facts.publish_server_runtime_needed ?? dev),
    'ui-web': enabled(facts.publish_ui_web_needed ?? dev),
  };
  const products = Object.fromEntries(Object.entries(publications).map(([product, requested]) => [
    product, resumeNodeIds ? resumeNodeIds.includes(`${product}:verify`) : requested || Boolean(resumedVersions[product]),
  ]));
  return { channel, dev, products, npmProducts, resumedVersions, rollingComplete };
}

export function planGraph(admitted, { dryRun = false, resumeNodeIds, requestedNodeIds } = {}) {
  const { channel, dev, products, npmProducts, resumedVersions, rollingComplete } = resolveReleaseGraphProducts(admitted, resumeNodeIds);
  const plansNpm = Object.values(npmProducts).some(Boolean) && !enabled(admitted.resumeNpmComplete);
  const needsLauncher = (products.cli && !resumedVersions.cli) || (products.stack && !resumedVersions.stack)
    || (plansNpm && (npmProducts.cli || npmProducts.stack));
  const resumedIds = resumeNodeIds && new Set(resumeNodeIds);
  if (requestedNodeIds && !resumedIds) throw new Error('[release] --nodes requires a saved operation to resume');
  const selected = RELEASE_NODES.filter((node) => {
    if (resumedIds) return resumedIds.has(node.id);
    const [product, phase] = node.id.split(':');
    if (dryRun && !node.build) return false;
    if (node.id === windows.id) return needsLauncher;
    if (node.id === npm.id) return plansNpm;
    if (node.id === snapshot.id || product === 'terminal') {
      return !admitted.legacyTail && Object.values(products).some(Boolean) && channel === 'stable';
    }
    if (!products[product]) return plansNpm && npmProducts[product] && (phase === 'verify' || node.id === npmCandidateNodes[product]);
    if (phase === 'promote' && enabled(rollingComplete[product])) return false;
    return !resumedVersions[product] || !(node.build || phase === 'sign-darwin' || (product !== 'cli' && phase === 'publish'));
  });
  const selectedIds = new Set(selected.map(({ id }) => id));
  if (resumedIds && selectedIds.size !== resumedIds.size) {
    throw new Error('[release] resume contains unknown node IDs');
  }
  const graph = selected.map((node) => ({
    ...node,
    deps: (node.needsReleaseNotes && node.id.endsWith(':publish') ? [...node.deps, snapshot.id] : node.deps)
      .filter((id) => selectedIds.has(id) && (node.id !== npm.id || (id === windows.id
        ? npmProducts.cli || npmProducts.stack : npmProducts[id.split(':')[0]]))),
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

export function releaseNodeVersion(admitted, id) {
  const product = id.split(':')[0];
  return admitted.versions?.[product];
}

export function npmProductsForNode(node) {
  return Object.keys(npmCandidateNodes).filter((product) => node.deps.includes(npmCandidateNodes[product]));
}
