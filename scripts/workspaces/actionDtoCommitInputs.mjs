export const TEST_OR_DOC = /(?:^|\/)(?:__tests__|__snapshots__|docs)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.mdx?$/iu;
export const SDK_ROOT = 'packages/plugin-sdk';
export const SDK_API_CENSUS = `${SDK_ROOT}/API.md`;
export const SDK_TOOLCHAIN_OUTPUT = `${SDK_ROOT}/src/ui/build/publicToolchainCompatibility.generated.ts`;
export const PROTOCOL_POLICY_INPUTS = ['packages/protocol/scripts/generate-embedded-feature-policies.mjs', '.github/feature-policy'];

export function sdkApiPathsTouched(paths) {
  return paths.some(path => path === SDK_API_CENSUS || path === `${SDK_ROOT}/package.json`
    || (!TEST_OR_DOC.test(path) && path !== SDK_TOOLCHAIN_OUTPUT
      && (path.startsWith(`${SDK_ROOT}/src/`)
        || /^packages\/plugin-sdk\/scripts\/(?:apiSurface|publicationSpec)/u.test(path))));
}

export function actionDtoPathsTouched(paths) {
  const inputs = [
    'packages/protocol/src', ...PROTOCOL_POLICY_INPUTS, SDK_ROOT + '/scripts/generateActionTypeMap.mjs',
    SDK_ROOT + '/scripts/deriveActionDtos.mjs', SDK_ROOT + '/scripts/projectCatalogMetadata.mjs',
    SDK_ROOT + '/scripts/readActionCatalog.mjs', SDK_ROOT + '/scripts/shareActionDtoStructures.mjs',
    SDK_ROOT + '/scripts/shareWorkflowDtoStructures.mjs', SDK_ROOT + '/package.json',
    'packages/protocol/package.json', 'pnpm-lock.yaml',
  ];
  // The DTO compiler reads authored SDK source for support aliases.
  return paths.some(path => !TEST_OR_DOC.test(path) && (
    (path.startsWith(SDK_ROOT + '/src/') && path !== SDK_TOOLCHAIN_OUTPUT)
    || inputs.some(input => path === input || path.startsWith(input + '/'))
  ));
}
