export const TEST_OR_DOC = /(?:^|\/)(?:__tests__|__snapshots__|docs)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.mdx?$|^packages\/plugins\/[^/]+\/vitest(?:\.[\w-]+)?\.config\.ts$/iu;
export const SDK_ROOT = 'packages/plugin-sdk';
export const ACTION_TYPE_MAP_ENTRY = `${SDK_ROOT}/scripts/generateActionTypeMap.mjs`;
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
