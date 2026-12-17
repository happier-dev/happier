import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export const TEST_OR_DOC = /(?:^|\/)(?:__tests__|__snapshots__|docs)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.mdx?$|^packages\/plugins\/[^/]+\/vitest(?:\.[\w-]+)?\.config\.ts$/iu;
export const SDK_ROOT = 'packages/plugin-sdk';
export const ACTION_TYPE_MAP_ENTRY = `${SDK_ROOT}/scripts/generateActionTypeMap.mjs`;
export const ACTION_TYPE_MAP_REPAIR = 'pnpm --filter @happier-dev/plugin-sdk generate:action-type-map';
export const SDK_API_CENSUS = `${SDK_ROOT}/API.md`;
export const SDK_TOOLCHAIN_OUTPUT = `${SDK_ROOT}/src/ui/build/publicToolchainCompatibility.generated.ts`;
export const PROTOCOL_POLICY_INPUTS = ['packages/protocol/scripts/generate-embedded-feature-policies.mjs', '.github/feature-policy'];

const SDK_ACTION_OUTPUT = /^packages\/plugin-sdk\/src\/actions\/(?:actionTypeMap\.generated\.ts|dtos\/[A-Za-z0-9_-]+\.generated\.ts)$/u;
const PROTOCOL_ACTION_OUTPUTS = new Set([
  'packages/protocol/src/actions/clientRoutedActionIds.generated.ts',
  'packages/protocol/src/tools/autoApprovedNames.generated.ts',
]);

export function isSdkActionDtoOutput(path) {
  return SDK_ACTION_OUTPUT.test(path);
}

export function isActionDtoOutput(path) {
  return isSdkActionDtoOutput(path) || PROTOCOL_ACTION_OUTPUTS.has(path);
}

export function sdkApiPathsTouched(paths) {
  return paths.some(path => path === SDK_API_CENSUS || path === `${SDK_ROOT}/package.json`
    || path.startsWith('scripts/api-governance/')
    || (!TEST_OR_DOC.test(path) && path !== SDK_TOOLCHAIN_OUTPUT
      && (path.startsWith(`${SDK_ROOT}/src/`)
        || /^packages\/plugin-sdk\/scripts\/(?:apiSurface|publicationSpec)/u.test(path))));
}

const dtoGenerators = [
  ACTION_TYPE_MAP_ENTRY, SDK_ROOT + '/scripts/deriveActionDtos.mjs', SDK_ROOT + '/scripts/projectCatalogMetadata.mjs',
  SDK_ROOT + '/scripts/readActionCatalog.mjs', SDK_ROOT + '/scripts/shareActionDtoStructures.mjs',
  SDK_ROOT + '/scripts/shareWorkflowDtoStructures.mjs',
];

export function canDeferSdkDeclarations(paths) {
  return !paths.some(path => dtoGenerators.includes(path) || isActionDtoOutput(path));
}

export function actionDtoPathsTouched(paths, revisions) {
  const inputs = [
    'packages/protocol/src', ...PROTOCOL_POLICY_INPUTS, ...dtoGenerators, SDK_ROOT + '/package.json',
    'packages/protocol/package.json', 'pnpm-lock.yaml',
  ];
  const sources = paths.filter(path => !TEST_OR_DOC.test(path));
  if (sources.some(path => inputs.some(input => path === input || path.startsWith(input + '/')))) return true;
  const sdk = sources.filter(path => path.startsWith(SDK_ROOT + '/src/') && path !== SDK_TOOLCHAIN_OUTPUT);
  if (!sdk.length) return false;
  if (!revisions?.base || sdk.some(isActionDtoOutput)) return true;
  // deriveActionDtos reads authored SDK files for named support imports and
  // re-exports. Check both snapshots: removing the last import changes the DTOs.
  // Whole files matter because a multiline import can change far from its path.
  const { git, base, tree } = revisions;
  try {
    git(['--literal-pathspecs', 'grep', '--threads=1', '-l', '-F', 'pluginActionDtoSupport.generated', base, tree, '--', ...sdk]);
    return true;
  } catch (error) {
    if (error.status === 1 && !error.stderr?.length) return false;
    throw error;
  }
}

/** Read the prepared output map recorded by the Action writer in its private capture cache. */
export function readActionDtoOutputInventory(capture) {
  const root = realpathSync(capture);
  const cache = JSON.parse(readFileSync(resolve(root, SDK_ROOT, 'node_modules/.cache/happier-action-type-map.json'), 'utf8'));
  const output = resolve(root, SDK_ROOT, 'src/actions/actionTypeMap.generated.ts');
  if (cache?.version !== 1 || cache.outputPath !== output || !Array.isArray(cache.outputDigests)) {
    throw new Error('Action generator did not declare outputs for this source capture');
  }
  const outputs = new Set(cache.outputDigests.map(([path]) => {
    if (typeof path !== 'string' || !isAbsolute(path)) {
      throw new Error('Action generator declared an invalid output path');
    }
    const name = relative(root, path).split(sep).join('/');
    if (!name || isAbsolute(name) || name === '..' || name.startsWith('../')) {
      throw new Error('Action generator declared an output outside its source capture');
    }
    return name;
  }));
  if (!cache.outputDigests.some(([path]) => path === output)) {
    throw new Error('Action generator did not declare its public type map');
  }
  return outputs;
}
