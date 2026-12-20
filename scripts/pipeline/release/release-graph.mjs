import { selectsMobileNative, selectsMobileSubmit, shouldPublishUiWeb } from './lib/ui-release-selection.mjs';
import { BUNDLE_CANDIDATE_PLATFORMS } from '../tauri/bundle-candidate.mjs';
import { CLI_BINARY_TARGETS } from '../../../packages/cli-common/src/componentArtifacts/targets.ts';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';
import { resolveReleaseValidationPlan } from '../release-validation/resolve-validation-plan.mjs';

const windows = { id: 'shared:windows-launcher', placement: 'windows', trusted: false, deps: [], build: true };
export const SOURCE_BINARY_SMOKE_NODE_ID = 'shared:source-binary-smoke';
const sourceBinarySmoke = {
  id: SOURCE_BINARY_SMOKE_NODE_ID, placement: 'release-source-validation', workflow: 'release-source-validation.yml', trusted: false, deps: [],
};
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

const ota = [
  { id: 'mobile:prepare-ota', placement: 'linux-untrusted', trusted: false, build: true, deps: [] },
  { id: 'mobile:publish-ota', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true,
    withholdSharedSigningSecrets: true, deps: ['mobile:prepare-ota'] },
];
const apk = [
  { id: 'mobile:build-apk', placement: 'mobile-android', trusted: true, deps: [],
    canRunOnMac: (env) => Boolean(env.JAVA_HOME && (env.ANDROID_HOME || env.ANDROID_SDK_ROOT)) },
  { id: 'mobile:publish-apk', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true, deps: ['mobile:build-apk'] },
];
const ios = {
  id: 'mobile:build-ios', platform: 'ios', placement: 'mobile-ios', trusted: true, deps: [],
  canRunOnMac: () => true,
};
const native = [{ id: 'mobile:build-android', platform: 'android', placement: 'mobile-android', trusted: true, deps: [] }, ios];
const submit = native.map(({ platform, id }) => ({
  id: `mobile:submit-${platform}`, platform, placement: 'linux-release-shared', trusted: true,
  withholdSharedSigningSecrets: true, deps: [id],
}));
const testflight = {
  id: 'mobile:testflight', placement: 'mobile-reconcile', trusted: true, nonBlocking: true, detach: true, bestEffort: true,
  deps: ['mobile:build-ios', 'mobile:submit-ios'],
};
const appStore = {
  id: 'mobile:publish-app-store', placement: 'mobile-reconcile', trusted: true, nonBlocking: true, detach: true, requiredDispatch: true,
  deps: ['mobile:build-ios', 'mobile:submit-ios'],
};

const devIos = {
  id: 'mobile:dev-ios', placement: 'dev-ios', trusted: true, nonBlocking: true, detach: true, bestEffort: true, deps: [],
};
export const devIosNodeIds = (submit) => ['mobile:build-ios', ...(submit ? ['mobile:submit-ios', testflight.id] : [])];

const desktopBuilds = BUNDLE_CANDIDATE_PLATFORMS.map((platform) => ({
  id: `desktop:build-${platform}`, platform,
  placement: platform.startsWith('darwin-') ? 'desktop-darwin-build' : `desktop-${platform.split('-')[0]}-build`,
  trusted: false, build: true, deps: [],
}));
const desktopFinalizers = desktopBuilds.map(({ id, platform, placement }) => ({
  id: `desktop:finalize-${platform}`, platform, placement: placement === 'desktop-darwin-build' ? 'darwin' : placement.replace(/-build$/u, ''), trusted: true, deps: [id],
}));
const desktopValidation = {
  id: 'desktop:validate', placement: 'linux-untrusted', trusted: false, hosted: true,
  deps: ['desktop:finalize-linux-x86_64', 'cli:validate'],
};
const desktopPublish = {
  id: 'desktop:publish', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true,
  deps: [...desktopFinalizers.map(({ id }) => id), desktopValidation.id],
};
const desktopPromote = {
  id: 'desktop:promote', placement: 'linux-release-shared', trusted: true, needsReleaseNotes: true,
  deps: [desktopPublish.id],
};

const uiReleaseNodes = [...ota, ...apk, ...native, ...submit, testflight, appStore, devIos,
  ...desktopBuilds, ...desktopFinalizers, desktopValidation, desktopPublish, desktopPromote];

function selectUiReleaseNodes(admitted, localIos) {
  const dev = admitted.environment === 'dev';
  const devUi = dev && (admitted.deployTargets ?? []).includes('ui');
  const action = admitted.dispatch?.uiExpoAction ?? admitted.uiExpoAction ?? (devUi ? 'full' : 'none');
  const desktopMode = admitted.dispatch?.desktopMode ?? admitted.desktopMode ?? (devUi ? 'build_and_publish' : 'none');
  const completed = admitted.uiCompleted ?? {};
  const buildsNative = selectsMobileNative(action);
  const submits = selectsMobileSubmit(action);
  const selected = [
    ...(!completed.ota && ['ota', 'full'].includes(action) ? ota : []),
    ...(!completed.apk && buildsNative ? apk : []),
    ...(!dev && buildsNative ? native.filter(({ platform }) =>
      !completed[platform === 'ios' ? 'nativeIos' : 'nativeAndroid']) : []),
    ...(!dev && submits ? submit.filter(({ platform }) =>
      !completed[platform === 'ios' ? 'nativeIos' : 'nativeAndroid']) : []),
    ...(!dev && submits && !completed.nativeIos ? [testflight, appStore] : []),
    ...(!completed.desktop && desktopMode !== 'none' ? [...desktopBuilds, ...desktopFinalizers] : []),
    ...(!completed.desktop && desktopMode === 'build_and_publish'
      ? [...(!dev ? [desktopValidation] : []), desktopPublish, desktopPromote] : []),
  ].map(({ id }) => id);
  if (dev && buildsNative && !completed.nativeIos) selected.push(...(localIos ? devIosNodeIds(submits) : [devIos.id]));
  return new Set(selected);
}

export const RELEASE_PRODUCT_MANIFESTS = Object.freeze({
  cli: 'apps/cli/package.json',
  stack: 'apps/stack/package.json',
  server: 'apps/server/package.json',
  'ui-web': 'apps/ui/package.json',
  desktop: 'apps/ui/package.json',
  mobile: 'apps/ui/package.json',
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
const uiAssetBuild = { id: 'release-notes:build', placement: 'linux-untrusted', trusted: false, build: true, deps: [] };
const uiAssetPublish = shared('release-notes:publish', uiAssetBuild.id);
const needsUiAssets = (node) => node.id === 'ui-web:publish'
  || ['mobile:publish-ota', 'mobile:publish-apk', 'desktop:publish'].includes(node.id)
  || node.id.startsWith('mobile:submit-');
const snapshot = { id: 'issues:snapshot', placement: 'issues', trusted: true, bestEffort: true, nonBlocking: true, deps: [] };
const publishesBeforeIssueAdvance = (node) => node.needsReleaseNotes || node.id.startsWith('docker:')
  || node.id.startsWith('deploy:') || node.id.startsWith('mobile:submit-')
  || [npm.id, uiAssetPublish.id, devIos.id].includes(node.id);
const rolling = [promote.id, ...componentNodes.filter(({ id }) => id.endsWith(':promote')).map(({ id }) => id),
  'mobile:publish-apk', desktopPromote.id];
const verifyRolling = { id: 'terminal:verify', placement: 'coordinator', trusted: false, deps: rolling };
const candidateValidation = [validate.id, ...componentNodes.filter(({ id }) => id.endsWith(':validate')).map(({ id }) => id)];
const main = { ...shared('terminal:main', verifyRolling.id), deps: [verifyRolling.id, npm.id, ...candidateValidation], withholdSharedSigningSecrets: true };
const latest = { ...shared('terminal:latest', main.id), deps: [main.id, ...candidateValidation],
  withholdSharedSigningSecrets: true };
const issues = { id: 'terminal:issues', placement: 'issues', trusted: true, bestEffort: true, nonBlocking: true, deps: [main.id, latest.id, verifyRolling.id, snapshot.id] };
const syncDev = { ...shared('terminal:sync-dev', main.id), withholdSharedSigningSecrets: true };

const hostedImages = { id: 'docker:hosted-server', placement: 'docker', trusted: true, products: ['server'], deps: ['server:validate'] };
// The aggregate ID remains readable for operations saved before per-image publication.
const legacyDocker = { id: 'docker:publish', placement: 'docker', trusted: true, deps: [validate.id, 'server:validate'] };
const dockerRelay = { id: 'docker:publish-relay', placement: 'docker', trusted: true, products: ['server'], deps: ['server:validate'] };
const dockerDevBox = { id: 'docker:publish-dev-box', placement: 'docker', trusted: true, products: ['cli'], deps: [validate.id] };
const publicDockerIds = new Set([legacyDocker.id, dockerRelay.id, dockerDevBox.id]);
export const isPublicDockerNode = (node) => publicDockerIds.has(node.id);
const hostedUiImage = { id: 'docker:hosted-ui', placement: 'docker', trusted: true, deps: ['ui-web:validate'] };
const deployRef = (component) => ({
  id: `deploy:ref-${component}`, placement: 'linux-release-shared', hosted: true, trusted: true, independent: true,
  deps: [`docker:hosted-${component}`],
});
const deploy = (component) => ({
  id: `deploy:${component}`, placement: `deploy-${component}`, workflow: 'deploy.yml', trusted: true, independent: true,
  deps: [`deploy:ref-${component}`, `docker:hosted-${component}`],
});
const serverRevision = {
  id: 'deploy:verify-server', placement: 'linux-release-shared', hosted: true, trusted: true, independent: true,
  deps: ['deploy:server'],
};
const cloudflareDeploys = ['website', 'docs'].map((component) => ({
  id: `deploy:${component}`, placement: `deploy-${component}`,
  workflow: `promote-${component}.yml`, trusted: true, independent: true, deps: [],
}));
const homebrew = { id: 'homebrew:publish', placement: 'linux-release-shared', hosted: true, trusted: true, products: ['cli'], deps: [promote.id] };
const deploymentNodes = [legacyDocker, dockerRelay, dockerDevBox, hostedImages, hostedUiImage, ...['server', 'ui'].flatMap((component) => [deployRef(component), deploy(component)]), serverRevision, ...cloudflareDeploys, homebrew];

function deploymentRequested(admitted, component) {
  const facts = admitted.bumpPlan ?? {};
  return admitted.environment !== 'dev' && (enabled(facts[`resume_deploy_${component}_requested`]) || (
    (admitted.dispatch?.deployTargets ?? admitted.deployTargets)?.includes(component)
    && (enabled(facts[`deploy_${component}_needed`]) || (facts[`bump_${component}`] ?? 'none') !== 'none'
      || enabled(admitted.dispatch?.forceDeploy ?? facts.force_deploy))
  ));
}

export const RELEASE_NODES = Object.freeze([
  sourceBinarySmoke, windows, armPty, ...builds, sign, publish, verify, validate, promote, ...componentNodes, ...uiReleaseNodes, uiAssetBuild, uiAssetPublish, ...deploymentNodes, npm, snapshot, verifyRolling, main, latest, issues, syncDev,
].map((node) => Object.freeze({ ...node, deps: Object.freeze(node.deps) })));

export function releaseValidationPlanInputs(request, products) {
  const { overrides } = request.dispatch ?? {};
  const risks = request.verificationRisks ?? request.risks;
  const csv = (suites) => suites.split(',').map((id) => id.trim()).filter(Boolean);
  return {
    profileId: request.profile,
    hasCliCandidate: products.includes('cli'),
    hasServerCandidate: products.includes('server'),
    hasPublishedRelayPredecessor: request.environment === 'production',
    risks: { cliUpgrade: Boolean(risks?.cliUpgrade), sessionContinuity: Boolean(risks?.sessionContinuity),
      relayUpgrade: Boolean(risks?.relayUpgrade) },
    includeSuiteIds: csv(request.includeValidationSuites ?? overrides?.includeValidationSuiteIds.join(',') ?? ''),
    waiveSuiteIds: csv(request.waiveValidationSuites ?? overrides?.waiveValidationSuiteIds.join(',') ?? ''),
  };
}

export function canRunReleaseNodeInPlace(node, { mode, platform, env }) {
  if (node.placement === 'coordinator') return true;
  if (mode !== 'local' || platform !== 'darwin' || node.hosted) return false;
  if (node.canRunOnMac) return node.canRunOnMac(env);
  return node.target !== 'linux-x64'
    && ['linux-untrusted', 'linux-release-shared', 'darwin', 'desktop-darwin-build'].includes(node.placement);
}

// Hosted jobs for these placements have read-only tokens and no release secrets.
const unsignedBuildPlacements = new Set([
  'linux-untrusted', 'windows', 'linux-arm64', 'desktop-darwin-build', 'desktop-linux-build', 'desktop-windows-build',
]);
export function canBuildBeforeSourceValidation(node) {
  return node.build === true && node.trusted === false && !node.workflow && unsignedBuildPlacements.has(node.placement);
}

const enabled = (value) => value === true || value === 'true';

export function resolveReleaseGraphProducts(admitted, resumeNodeIds = admitted.resumeNodeIds) {
  const channel = normalizePublicReleaseChannel(admitted.environment);
  if (!channel) throw new Error('[release] unsupported graph channel');
  const dev = formatPublicReleaseChannel(channel) === 'dev';
  const facts = admitted.bumpPlan ?? {};
  const { resumeVersions: resumedVersions = {}, resumeRollingComplete: rollingComplete = {}, resumeNpmProducts = [] } = admitted;
  const npmProducts = {
    cli: (dev && (admitted.deployTargets?.includes('cli') ?? true)) || enabled(facts.publish_cli) || resumeNpmProducts.includes('cli'),
    stack: enabled(facts.npm_publish_stack_needed) || resumeNpmProducts.includes('stack'),
    server: enabled(facts.npm_publish_server_needed) || resumeNpmProducts.includes('server'),
  };
  if (resumeNodeIds?.includes(npm.id)) {
    // Pre-graph-expansion checkpoints omitted the product list for CLI npm.
    const recorded = admitted.resumeNpmProducts ?? ['cli'];
    for (const product of Object.keys(npmProducts)) npmProducts[product] = recorded.includes(product);
  }
  const serverDeployRequested = deploymentRequested(admitted, 'server');
  const devTarget = (target) => dev && (admitted.deployTargets?.includes(target) ?? true);
  const publications = {
    cli: devTarget('cli') || enabled(facts.publish_cli_binaries),
    stack: enabled(facts.publish_stack ?? devTarget('stack')),
    server: enabled(facts.publish_server_runtime_needed ?? devTarget('server_runner')) || serverDeployRequested,
    'ui-web': enabled(facts.publish_ui_web_needed ?? (dev && shouldPublishUiWeb({
      deployTargets: admitted.deployTargets ?? ['ui'],
      uiExpoAction: admitted.uiExpoAction ?? 'full',
      desktopMode: admitted.desktopMode ?? 'build_and_publish',
      // Unscoped UI includes web. Turning both app phases off selects only web.
      publishUiWeb: (admitted.uiExpoAction === undefined && admitted.desktopMode === undefined)
        || (admitted.uiExpoAction === 'none' && admitted.desktopMode === 'none'),
    }))),
  };
  const products = Object.fromEntries(Object.entries(publications).map(([product, requested]) => [
    product, resumeNodeIds ? resumeNodeIds.includes(`${product}:verify`) : requested || Boolean(resumedVersions[product]),
  ]));
  return { channel, dev, products, npmProducts, resumedVersions, rollingComplete, serverDeployRequested };
}

export function planGraph(admitted, { dryRun = false, resumeNodeIds, requestedNodeIds, host } = {}) {
  const { channel, dev, products, npmProducts, resumedVersions, rollingComplete, serverDeployRequested } = resolveReleaseGraphProducts(admitted, resumeNodeIds);
  const plansNpm = Object.values(npmProducts).some(Boolean) && !enabled(admitted.resumeNpmComplete);
  const needsLauncher = (products.cli && !resumedVersions.cli) || (products.stack && !resumedVersions.stack)
    || (plansNpm && (npmProducts.cli || npmProducts.stack));
  const resumedIds = resumeNodeIds && new Set(resumeNodeIds);
  if (requestedNodeIds && !resumedIds) throw new Error('[release] --nodes requires a saved operation to resume');
  const localIos = dev && host && canRunReleaseNodeInPlace(ios, host);
  const localDevIosNodes = localIos ? new Set(devIosNodeIds(true)) : new Set();
  const uiIds = selectUiReleaseNodes(admitted, localIos);
  const facts = admitted.bumpPlan ?? {};
  const serverDeploy = serverDeployRequested && !enabled(facts.resume_deploy_server_complete);
  const uiDeploy = !dev && (products['ui-web'] || enabled(facts.resume_deploy_ui_web_requested))
    && !enabled(facts.deploy_ui_resume_complete);
  const buildRelay = products.server && (dev || enabled(facts.publish_docker_relay)
    || enabled(facts.resume_docker_requested) && enabled(facts.resume_server_requested));
  const buildDevBox = products.cli && (dev || enabled(facts.publish_docker_dev_box)
    || enabled(facts.resume_docker_requested) && enabled(facts.resume_cli_requested));
  const staticDeployIds = cloudflareDeploys.filter(({ id }) => {
    const component = id.split(':')[1];
    return deploymentRequested(admitted, component) && !enabled(facts[`resume_deploy_${component}_complete`]);
  }).map(({ id }) => id);
  const deployIds = new Set([
    ...(!enabled(facts.resume_docker_complete) ? [buildRelay && dockerRelay.id, buildDevBox && dockerDevBox.id].filter(Boolean) : []),
    ...(serverDeploy ? [hostedImages.id] : []),
    ...(uiDeploy ? [hostedUiImage.id] : []),
    ...(serverDeploy ? ['deploy:ref-server', 'deploy:server', serverRevision.id] : []),
    ...(uiDeploy ? ['deploy:ref-ui', 'deploy:ui'] : []),
    ...staticDeployIds,
    ...(channel === 'stable' && products.cli ? [homebrew.id] : []),
  ]);
  const publishesUiAssets = !dev && (products['ui-web'] || uiIds.size > 0);
  const selected = RELEASE_NODES.filter((node) => {
    if (resumedIds) return resumedIds.has(node.id);
    if (node.id === sourceBinarySmoke.id) return false;
    const [product, phase] = node.id.split(':');
    if (deploymentNodes.some(({ id }) => id === node.id)) return deployIds.has(node.id);
    if (product === 'release-notes') return publishesUiAssets;
    if (product === 'mobile' || product === 'desktop') return uiIds.has(node.id);
    if (node.id === windows.id) return needsLauncher;
    if (node.id === npm.id) return plansNpm;
    const publishes = Object.values(products).some(Boolean) || uiIds.size > 0 || deployIds.size > 0 || plansNpm;
    const stable = channel === 'stable' && publishes;
    if (node.id === snapshot.id || node.id === issues.id) return stable || (dev && publishes && admitted.sourceSha === admitted.devHeadSha && Boolean(admitted.devHeadSha));
    if (node.id === main.id || node.id === latest.id) return stable;
    if (node.id === syncDev.id) return stable && admitted.profile === 'stable' && admitted.syncDev !== false;
    if (node.id === verifyRolling.id) return Object.values(products).some(Boolean) || enabled(rollingComplete['ui-desktop'])
      || uiIds.has('mobile:publish-apk') || uiIds.has(desktopPromote.id);
    if (!products[product]) return plansNpm && npmProducts[product] && (phase === 'verify' || node.id === npmCandidateNodes[product]);
    if (phase === 'promote' && enabled(rollingComplete[product])) return false;
    return !resumedVersions[product] || !(node.build || phase === 'sign-darwin' || (product !== 'cli' && phase === 'publish'));
  });
  if (resumedIds && selected.length !== resumedIds.size) {
    throw new Error('[release] resume contains unknown node IDs');
  }
  const smokeConsumers = !dryRun && admitted.profile
    && (resumedIds?.has(sourceBinarySmoke.id) || !resumedIds && !admitted.sourceBinarySmokeValidated)
    ? selected.filter((node) => node.workflow === 'release-verify.yml'
      && resolveReleaseValidationPlan(releaseValidationPlanInputs(admitted, [node.id.split(':')[0]])).run_binary_smoke === 'true')
    : [];
  if (!resumedIds && smokeConsumers.length) selected.unshift(sourceBinarySmoke);
  const runnable = dryRun ? selected.filter((node) => canBuildBeforeSourceValidation(node) && node.id !== uiAssetBuild.id) : selected;
  const selectedIds = new Set(runnable.map(({ id }) => id));
  const requiredProducts = runnable.filter((entry) => (!entry.nonBlocking || entry.requiredDispatch)
    && !(dev && (entry.id === npm.id || isPublicDockerNode(entry) || entry.id.startsWith('desktop:')))
    && ![snapshot.id, issues.id, verifyRolling.id].includes(entry.id));
  const graph = runnable.map((node) => ({
    ...node,
    ...(isPublicDockerNode(node) ? { bestEffort: dev } : {}),
    ...(node.id === legacyDocker.id ? { products: admitted.resumeDockerProducts } : {}),
    deps: [
      ...node.deps.filter((id) => node.id !== legacyDocker.id || admitted.resumeDockerProducts?.includes(id.split(':')[0])),
      ...(publishesBeforeIssueAdvance(node) ? [snapshot.id] : []),
      ...(needsUiAssets(node) ? [uiAssetPublish.id] : []),
      ...(smokeConsumers.includes(node) ? [sourceBinarySmoke.id] : []),
      ...(node.id === main.id ? [...deploymentNodes.map(({ id }) => id), uiAssetPublish.id, ...uiReleaseNodes.filter((entry) => !entry.nonBlocking || entry.requiredDispatch).map(({ id }) => id)] : []),
      ...(node.id === issues.id && dev ? requiredProducts.map(({ id }) => id) : []),
    ]
      .filter((id) => selectedIds.has(id) && (node.id !== npm.id || id === snapshot.id || (id === windows.id
        ? npmProducts.cli || npmProducts.stack : npmProducts[id.split(':')[0]]))),
    ...(dev && (node.id.startsWith('desktop:') || localDevIosNodes.has(node.id)) ? { nonBlocking: true, bestEffort: true } : {}),
    ...(node.platform && node.id.startsWith('mobile:build-') && selectedIds.has(`mobile:submit-${node.platform}`)
      ? { storeSubmit: true } : {}),
    ...(node.id === devIos.id ? { devIosSubmit: selectsMobileSubmit(admitted.uiExpoAction
      ?? (admitted.deployTargets?.includes('ui') ? 'full' : 'none')) } : {}),
    ...(node.id === npm.id ? { nonBlocking: dev, detach: dev } : {}),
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
