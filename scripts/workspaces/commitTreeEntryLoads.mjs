import { execFileSync } from 'node:child_process';
import { dirname, posix } from 'node:path';
import { bundledPluginPackageName } from '../../apps/cli/scripts/build-owned/bundledPluginMembership.ts';
import { ACTION_TYPE_MAP_ENTRY, actionDtoPathsTouched, isActionDtoOutput, sdkApiPathsTouched, TEST_OR_DOC, SDK_API_CENSUS, SDK_ROOT, SDK_TOOLCHAIN_OUTPUT, PROTOCOL_POLICY_INPUTS } from './actionDtoCommitInputs.mjs';
import { BUNDLED_MANIFEST_ASSET, selectBundledManifestChecks } from './commitPluginManifests.mjs';
import { parsePnpmWorkspacePackages } from '../../apps/stack/scripts/utils/proc/workspace_package_manifests.mjs';
import { SERVER_SCHEMA_SYNC } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';
import { workspaceSourcePackageClosure } from '../../packages/cli-common/sourceRuntimeEntries.mjs';

function gitAt(repo) {
  return (args, input) => execFileSync('git', args, { cwd: repo, input, maxBuffer: 2 ** 31, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Workspace packages of a tree, from its Git objects: `{ name -> { root, manifest } }`. */
function treeWorkspacePackages(git, tree, files) {
  const treeFiles = files ? [...files] : git(['ls-tree', '-r', '--name-only', '-z', tree]).toString().split('\0');
  const patterns = treeFiles.includes('pnpm-workspace.yaml')
    ? parsePnpmWorkspacePackages(git(['show', `${tree}:pnpm-workspace.yaml`]).toString())
    : ['apps/*', 'packages/*', 'packages/plugins/*'];
  const manifests = treeFiles.filter(path => path.endsWith('/package.json')
    && patterns.some(pattern => !pattern.startsWith('!') && posix.matchesGlob(posix.dirname(path), pattern))
    && !patterns.some(pattern => pattern.startsWith('!') && posix.matchesGlob(posix.dirname(path), pattern.slice(1))));
  const packages = new Map();
  if (!manifests.length) return packages;
  const out = git(['cat-file', '--batch'], `${manifests.map(path => `${tree}:${path}`).join('\n')}\n`);
  let pos = 0;
  for (const path of manifests) {
    const nl = out.indexOf(10, pos);
    const size = Number(out.subarray(pos, nl).toString().split(' ')[2]);
    const bytes = out.subarray(nl + 1, nl + 1 + size);
    pos = nl + 1 + size + 1;
    try {
      const manifest = JSON.parse(bytes.toString());
      if (typeof manifest.name === 'string') packages.set(manifest.name, { root: dirname(path), manifest });
    } catch { /* An unparsable manifest owns no graph; the manifest gate judges it. */ }
  }
  return packages;
}

export function readCommitTreeWorkspacePackages(repo, tree, files) {
  return treeWorkspacePackages(gitAt(repo), tree, files);
}

const BUNDLED_PLUGIN_COMPILER_INPUT = /^packages\/(?:plugin-sdk|protocol)\//u;
const COMPILER_TEST_OR_DOCS = /(?:^|\/)(?:docs|tests?|__tests__|__fixtures__)(?:\/|$)/u;

function isPluginCompilerInput(path) {
  return !TEST_FILE_RE.test(path) && !COMPILER_TEST_OR_DOCS.test(path) && /\.(?:[cm]?[jt]sx?|json)$/u.test(path);
}

export function touchesBundledPluginCompilerInputs(paths) {
  return paths.some(({ path }) => BUNDLED_PLUGIN_COMPILER_INPUT.test(path) && isPluginCompilerInput(path));
}

function bundledWorkspaceEntries(workspaces) {
  return new Map([...workspaces].filter(([, { root, manifest }]) => {
    const id = /^packages\/plugins\/([a-z0-9-]+)$/u.exec(root)?.[1];
    return id && bundledPluginPackageName(id, manifest);
  }));
}

function bundledPluginWorkspaceNames(packages) {
  return [...bundledWorkspaceEntries(packages).keys()];
}

export function bundledPluginCompilerRoots(repo, tree) {
  const packages = readCommitTreeWorkspacePackages(repo, tree);
  return bundledPluginWorkspaceNames(packages).map(name => packages.get(name).root);
}

export function affectsBundledPluginCompile({ repo, tree, paths }) {
  if (paths.some(({ path }) => /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.pnpmfile\.cjs|tsconfig[^/]*\.json|apps\/cli\/package\.json)$|^(?:patches|\.github\/feature-policy)\//u.test(path))) return true;
  const compilerPaths = paths.map(({ path }) => path).filter(isPluginCompilerInput);
  if (!compilerPaths.length) return false;
  const packages = readCommitTreeWorkspacePackages(repo, tree);
  const known = bundledPluginWorkspaceNames(packages);
  const workspaces = [...workspaceSourcePackageClosure(packages, known)].map(name => packages.get(name).root);
  return compilerPaths.some(path => BUNDLED_PLUGIN_COMPILER_INPUT.test(path)
    || workspaces.some(root => path.startsWith(root + '/')));
}

const WEBSITE_ACTION_CATALOG_ENTRY = 'apps/website/scripts/generate-actions-catalog.mjs';
const WEBSITE_ACTION_CATALOG_PATHS = [WEBSITE_ACTION_CATALOG_ENTRY, 'apps/website/scripts/writeChangedFile.mjs',
  'apps/website/src/r11/generated/actions-catalog.js', 'apps/website/src/r11/generated/actions-catalog-entries.js',
  'apps/website/src/r11/generated/bundled-plugins.ts', 'apps/ui/sources/keyboard', 'apps/ui/sources/text/translations',
  'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs',
  'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts',
  'apps/cli/assets/bundled-plugin-manifests'];

const PROTOCOL_EXPORTS_ENTRY = 'packages/protocol/scripts/generate-exports.mjs';
const WORKFLOW_STARTERS_ENTRY = 'apps/website/scripts/generate-workflow-starters.mjs';
const WORKFLOW_STARTERS_OUTPUTS = [
  'apps/website/src/r11/generated/workflow-starters.js',
  'apps/website/src/r11/generated/workflow-starter-maps.js',
];
const WORKFLOW_STARTERS_INPUTS = [WORKFLOW_STARTERS_ENTRY, 'apps/website/scripts/writeChangedFile.mjs',
  ...WORKFLOW_STARTERS_OUTPUTS, 'packages/protocol/src/workflows/builtins',
  'apps/ui/sources/text/translations/workflowExamplesTranslations.shared.ts'];

const SDK_TOOLCHAIN_ENTRY = `${SDK_ROOT}/scripts/generatePublicToolchainCompatibility.mjs`;
const SDK_TOOLCHAIN_MANIFESTS = ['apps/cli/package.json', 'apps/ui/package.json',
  'packages/plugin-ui/package.json', `${SDK_ROOT}/package.json`, 'package.json', 'pnpm-lock.yaml'];
const SDK_TOOLCHAIN_PROTOCOL_INPUTS = ['packages/protocol/src/plugins/publicToolchainFactsV1.ts',
  'packages/protocol/src/plugins/manifest', 'packages/protocol/src/plugins/ui'];
const sdkToolchainPathsTouched = paths => paths.some(path =>
  SDK_TOOLCHAIN_MANIFESTS.includes(path) || path === SDK_TOOLCHAIN_ENTRY || path === SDK_TOOLCHAIN_OUTPUT
  || (!TEST_OR_DOC.test(path) && SDK_TOOLCHAIN_PROTOCOL_INPUTS.some(input => path === input || path.startsWith(input + '/'))));

const WEBSITE_REPLAY_OUTPUTS = new Set(WEBSITE_ACTION_CATALOG_PATHS.slice(2, 5));

const SDK_API_SURFACE_ENTRY = SDK_ROOT + '/scripts/apiSurfaceCli.mjs';

const CLI_REPLAY_OUTPUT = /^(?:apps\/cli\/src\/plugins\/projection\/registry\/sources\/generatedBundled(?:PluginManifests|ActionCliHelp|CliHelpFacts|ActionCliCommandPaths)\.ts|apps\/cli\/assets\/bundled-plugin-manifests\/[a-z0-9-]+\.json)$/u;

const isStandaloneProductOutput = path => standaloneProductProjections.some(({ outputs }) => outputs.includes(path));

function generatedOutputProducer(path) {
  if (path === SDK_API_CENSUS) return 'sdk-api';
  if (WEBSITE_REPLAY_OUTPUTS.has(path)) return 'website';
  if (CLI_REPLAY_OUTPUT.test(path)) return 'cli';
  if (isActionDtoOutput(path)) return 'dto';
}

export function isCommitRegenerableOutput(path) {
  return generatedOutputProducer(path) !== undefined || isStandaloneProductOutput(path);
}


/** Run the owning renderers against the same captured tree the commit gate judges. */
function selectGeneratedOutputChecks(paths, hasWorkspace, revisions) {
  const sourceTouched = inputs => paths.some(path => !TEST_OR_DOC.test(path)
    && inputs.some(input => path === input || path.startsWith(`${input}/`)));
  const protocolSource = 'packages/protocol/src';
  const website = sourceTouched([...WEBSITE_ACTION_CATALOG_PATHS, 'apps/cli/package.json', 'pnpm-workspace.yaml',
    protocolSource, ...PROTOCOL_POLICY_INPUTS, 'packages/deployment-protocol/src', 'packages/brand/src'])
    && hasWorkspace('apps/website/package.json');
  const dto = (actionDtoPathsTouched(paths, revisions) || paths.some(isActionDtoOutput)) && hasWorkspace(ACTION_TYPE_MAP_ENTRY);
  const api = (sdkApiPathsTouched(paths) || dto) && hasWorkspace(SDK_API_SURFACE_ENTRY);
  const toolchain = sdkToolchainPathsTouched(paths) && hasWorkspace(SDK_TOOLCHAIN_ENTRY);
  const protocolExports = sourceTouched(['packages/protocol', 'packages/plugin-sdk', 'packages/plugin-ui',
    'packages/plugins', 'apps/cli/package.json', ...PROTOCOL_POLICY_INPUTS])
    && hasWorkspace(PROTOCOL_EXPORTS_ENTRY);
  const workflowStarters = sourceTouched(WORKFLOW_STARTERS_INPUTS) && hasWorkspace(WORKFLOW_STARTERS_ENTRY);
  return { website, api, toolchain, dto, protocolExports, workflowStarters };
}

function registeredGeneratedOutputChecks(git, tree, paths, base) {
  return selectGeneratedOutputChecks(paths, path => git(['ls-tree', '--name-only', tree, '--', path]).length > 0, { git, base, tree });
}


const sdkActionsEntry = 'packages/sdk/scripts/generateActions.ts';
const sdkActionsOutput = 'packages/sdk/src/actions/generated.ts';
const artifactViewersEntry = 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs';
const artifactViewersOutputs = [
  'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.d.ts',
  'apps/ui/sources/components/artifacts/artifactReadOnlyViewerIds.generated.ts',
];
const settingsEnglishEntry = 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts';
const settingsEnglishOutput = 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts';
const publicProfileFontsEntry = 'apps/server/scripts/generatePublicProfileFontCoverage.mjs';
const publicProfileFontsOutput = 'apps/server/sources/app/account/profile/render/publicProfileFontCoverage.generated.ts';
const embedTokenIdsEntry = 'packages/embed/scripts/generateThemeTokenIds.mjs';
const embedTokenIdsOutput = 'packages/embed/src/themeTokenIds.ts';
const embedPlaceholderEntry = 'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs';
const embedPlaceholderOutput = 'packages/embed/src/placeholderTheme.ts';
const embedPlaceholderInputs = 'apps/ui/scripts/embedPlaceholderThemeInputs.json';
const websiteCatalogueEntry = 'apps/website/scripts/i18n-extract.mjs';
const websiteSliceEntry = 'apps/website/scripts/i18n-slice-overlays.mjs';
const websiteWriteChangedFile = 'apps/website/scripts/writeChangedFile.mjs';
const websiteI18n = 'apps/website/src/i18n';
const websiteSliceRoot = `${websiteI18n}/generated/slices/`;
const websiteOverlayRoot = `${websiteI18n}/messages/overlays/`;
const overlayLocale = /^([a-z]{2,3}(?:-[A-Za-z0-9]+)*)\.json$/u;
export const isWebsiteSliceOutput = path => path.startsWith(websiteSliceRoot)
  && /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*\/(?!_routes\.json$)[\w-]+\.json$/u.test(path.slice(websiteSliceRoot.length));

const standaloneProductProjections = [
  { entry: 'apps/website/scripts/generate-plugin-manifest-schema.mjs', args: [],
    outputs: ['apps/website/public/schemas/plugin-manifest-v2.json'], requiresFeaturePolicies: true, scoped: true,
    inputs: ['packages/protocol/src/plugins/manifest', 'packages/protocol/src/plugins/contributions/agentCliMetadata.ts',
      websiteWriteChangedFile], capture: ['apps/website/package.json'] },
  { ...SERVER_SCHEMA_SYNC, args: ['--quiet'] },
  { entry: 'packages/plugins/pi/scripts/generateNativeProviderAuthEnv.mjs', args: [],
    outputs: ['packages/plugins/pi/src/agent/auth/nativeProviderAuthEnv.generated.ts'],
    inputs: ['packages/plugins/pi/package.json'], capture: ['pnpm-lock.yaml'] },
  { entry: 'apps/ui/tools/pdfjs/buildPdfjsWebViewBundle.mjs', args: [],
    outputs: ['apps/ui/sources/components/ui/media/pdf/pdfjsWebViewBundle.generated.ts'],
    inputs: ['apps/ui/package.json', 'apps/ui/tsconfig.json', 'pnpm-lock.yaml',
      'apps/ui/tools/pdfjs/pluginUiPresentationPure.ts', 'apps/ui/sources/encryption/base64.ts',
      'apps/ui/sources/scm/utils/filePresentation.ts', 'apps/ui/sources/components/ui/motion/gestureTokens.ts',
      'apps/ui/sources/components/ui/media/pdf', 'apps/ui/sources/components/ui/media/zoom',
      'packages/plugin-ui/src/presentation/find', 'packages/plugin-ui/src/presentation/media',
      'packages/plugin-ui/tsconfig.json', 'packages/protocol/src/crypto/base64.ts',
      'packages/protocol/package.json', 'packages/protocol/tsconfig.json'],
    capture: ['packages/plugin-ui/package.json'] },
  { entry: sdkActionsEntry, args: ['--write'], outputs: [sdkActionsOutput], requiresFeaturePolicies: true,
    inputs: ['packages/protocol/src/actions'], capture: ['packages/sdk', 'scripts/workspaces/workspaceBundleLock.mjs'] },
  { entry: artifactViewersEntry, args: [], outputs: artifactViewersOutputs,
    inputs: ['apps/ui/scripts/sourceUiAssetPaths.mjs', 'apps/cli/assets/bundled-plugin-manifests',
      'packages/protocol/src/plugins/openableContentViewerV1.ts',
      'packages/protocol/src/plugins/contributionKey.ts', 'scripts/workspaces/collectBundledArtifactViewers.mjs'],
    capture: ['apps/ui/scripts/localeAssetPaths.cjs',
      'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs'] },
  { entry: settingsEnglishEntry, args: ['--write'], outputs: [settingsEnglishOutput], scoped: true, requiresFeaturePolicies: true,
    inputs: ['packages/protocol/src/actions/settings', 'apps/ui/sources/text/translations'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/deployment-protocol', '@happier-dev/plugins-telemetry'],
    capture: ['apps/ui/package.json'] },
  { entry: publicProfileFontsEntry, args: [], outputs: [publicProfileFontsOutput],
    inputs: ['apps/server/assets/public-profile', 'apps/ui/sources/assets/fonts/Inter-Regular.ttf',
      'apps/ui/sources/assets/fonts/Inter-Medium.ttf', 'apps/ui/sources/assets/fonts/Inter-SemiBold.ttf'] },
  { entry: 'packages/protocol/scripts/generate-artifact-html-guest.mjs', args: [],
    outputs: ['packages/protocol/src/artifacts/artifactHtmlGuest.generated.json'],
    inputs: ['packages/protocol/src/artifacts/artifactHtmlFrameAdmissionV1.ts', 'packages/protocol/package.json', 'pnpm-lock.yaml'] },
  { entry: embedTokenIdsEntry, args: ['--write'], outputs: [embedTokenIdsOutput],
    inputs: ['packages/protocol/src/account/settings/themeProfileTokens.ts'] },
  { entry: embedPlaceholderEntry, args: ['--write'], outputs: [embedPlaceholderOutput], scoped: true,
    inputs: [embedPlaceholderInputs], inputDeclaration: embedPlaceholderInputs, capture: ['apps/ui/package.json'] },
  { entry: 'apps/website/scripts/i18n-dump-route-meta.mjs', args: ['--write-locales'],
    // i18n-apply-route-meta reads only routeMeta.<locale>.json in .parts.
    // The full website source capture below still supplies every locale.
    inputPrefix: `${websiteOverlayRoot}.parts/routeMeta.`,
    outputs: [`${websiteI18n}/generated/routeMeta.en.json`, 'apps/website/src/data/routeMetaI18n.ts'],
    inputs: ['apps/website/src/routes.tsx', 'apps/website/src/data', 'apps/website/src/r11/agentRoster.ts',
      'apps/website/scripts/i18n-apply-route-meta.mjs', 'apps/website/scripts/siteDeployment.mjs'],
    capture: ['apps/website/package.json', 'apps/website/src', 'apps/website/tsconfig.json', 'apps/website/worker'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/plugin-ui'] },
  { entry: websiteCatalogueEntry, args: [], outputs: [`${websiteI18n}/generated/en.json`, `${websiteI18n}/generated/dnt.json`],
    inputs: ['apps/website/src/data', `${websiteI18n}/overlay.ts`, websiteWriteChangedFile],
    capture: ['apps/website/package.json', 'apps/website/src', 'apps/website/tsconfig.json'],
    workspaceInputs: ['@happier-dev/brand', '@happier-dev/plugin-ui'] },
];

// Use the publication registries to recognize a packet's generated companions.
export function registeredPackageCoherenceOutputs(repo, tree, root, inputs, paths) {
  const git = gitAt(repo);
  const outputs = new Set(paths.filter(path => BUNDLED_MANIFEST_ASSET.test(path)
    && selectBundledManifestChecks([root + '/src/manifest.ts', path]).selected.size === 1
    && root.startsWith('packages/plugins/')));
  const projections = selectStandaloneProductProjections(git, tree, inputs);
  for (const projection of projections) for (const path of projection.outputs) outputs.add(path);
  if (outputs.size && registeredGeneratedOutputChecks(git, tree, [...outputs]).website) {
    for (const path of WEBSITE_REPLAY_OUTPUTS) outputs.add(path);
  }
  return outputs;
}

function selectWebsiteSliceContent(git, tree, paths) {
  const locales = new Set(paths.map(path => {
    if (path.startsWith(websiteOverlayRoot)) return overlayLocale.exec(path.slice(websiteOverlayRoot.length))?.[1];
    if (path.startsWith(websiteSliceRoot)) return path.slice(websiteSliceRoot.length).split('/')[0];
  }).filter(Boolean));
  const writerChanged = paths.includes(websiteSliceEntry) || paths.includes(websiteWriteChangedFile);
  if (!(locales.size || writerChanged) || !git(['ls-tree', '--name-only', tree, '--', websiteSliceEntry]).length) return;
  // The SSR writer owns slice membership. This copy writer refreshes the
  // tracked bodies from the rendered tree, including newly authored topology.
  const roots = writerChanged ? [websiteSliceRoot] : [...locales].map(locale => websiteSliceRoot + locale + '/');
  const outputs = git(['ls-tree', '-r', '--name-only', '-z', tree, '--', ...roots]).toString().split('\0')
    .filter(isWebsiteSliceOutput);
  if (!outputs.length) return;
  for (const path of outputs) locales.add(path.slice(websiteSliceRoot.length).split('/')[0]);
  return {
    entry: websiteSliceEntry,
    args: ['--refresh-content', ...outputs.map(path => path.slice(websiteSliceRoot.length))],
    outputs,
    inputs: [websiteWriteChangedFile, ...[...locales].flatMap(locale => [
      websiteOverlayRoot + locale + '.json', websiteSliceRoot + locale + '/_routes.json',
    ])],
  };
}

function selectStandaloneProductProjections(git, tree, paths, inlinePaths) {
  const sources = paths.filter(path => !TEST_OR_DOC.test(path));
  if (!sources.length) return [];
  const selected = standaloneProductProjections.flatMap(projection => {
    const { entry, inputs, outputs, inputDeclaration } = projection;
    if (!git(['ls-tree', '--name-only', tree, '--', entry]).length) return [];
    const declaredInputs = inputDeclaration && git(['ls-tree', '--name-only', tree, '--', inputDeclaration]).length
      ? JSON.parse(git(['show', `${tree}:${inputDeclaration}`]).toString()) : [];
    const projectionInputs = [...inputs, ...declaredInputs];
    const triggers = [entry, ...projectionInputs, ...outputs];
    const matches = path => (projection.inputPrefix && path.startsWith(projection.inputPrefix))
      || triggers.some(input => path === input || path.startsWith(input + '/'));
    // On retry the previous render's recorded inputs were already checked.
    // A parent can select a new writer only if this packet also selects it.
    if (!sources.some(matches) || (inlinePaths && !inlinePaths.some(path => !TEST_OR_DOC.test(path) && matches(path)))) {
      return [];
    }
    return [{ ...projection, inputs: projectionInputs }];
  });
  const sliceContent = selectWebsiteSliceContent(git, tree, paths);
  if (sliceContent) selected.push(sliceContent);
  return selected;
}

// Under `node -e '<importer>' <args>` argv[1] is an argument, not a path: compare only an existing file (a throw here
// broke every importer's load, gate.sh's textual step included).
