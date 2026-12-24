import { createDockerEngineSetupSteps, dockerEnginePresenceCheck, dockerEngineAccessModeInputSchema, DOCKER_ENGINE_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

function commandCheck(id: string, executable: string, args: string[], unsatisfiedExitCodes: number[] = []) {
  return { id, kind: 'command' as const, executable, args, check: { executable, args, unsatisfiedExitCodes } };
}

function distroPackages(family: 'ubuntu' | 'debian') {
  return createDockerEngineSetupSteps({ distribution: family, daemonUsername: { kind: 'targetFact', fact: 'daemon.username' }, enginePresent: false })
    .filter(step => step.kind === 'package').map(step => ({ ...step, when: [
    { checkId: 'supported-distro', status: ['satisfied' as const] },
    { checkId: 'ubuntu-family', status: [family === 'ubuntu' ? 'satisfied' as const : 'drifted' as const] },
    { checkId: dockerEnginePresenceCheck.id, status: ['drifted' as const] },
  ] }));
}

/** Both access modes share this recipe; shared engine data has no safe automatic inverse. */
export const dockerEngine: Omit<MachineRecipeV1, 'id'> = {
  revision: DOCKER_ENGINE_RECIPE_REF_V1.revision, title: 'Docker Engine', software: true, icon: 'desktop',
  description: { key: 'bundledPlugins.machineRecipes.recipes.dockerEngine.description', fallback: 'Rootless Docker is recommended for sandboxes. Docker group access is compatible but close to administrator power.' },
  inputSchema: { oneOf: [{ type: 'object', properties: {
    mode: { ...dockerEngineAccessModeInputSchema, enum: [dockerEngineAccessModeInputSchema.enum[0]] },
    daemonConfig: { type: 'object', properties: {}, additionalProperties: false },
  }, required: ['mode'], additionalProperties: false }, { type: 'object', properties: {
    mode: { ...dockerEngineAccessModeInputSchema, enum: [dockerEngineAccessModeInputSchema.enum[1]], default: 'group' },
    daemonConfig: { type: 'object', description: 'Reviewed daemon settings to merge. Leave empty to preserve existing values.', properties: {
      icc: { type: 'boolean' },
      'no-new-privileges': { type: 'boolean' },
      'log-driver': { type: 'string', minLength: 1 },
      'log-opts': { type: 'object', properties: {
        'max-size': { type: 'string', minLength: 1 },
        'max-file': { type: 'string', minLength: 1 },
      }, additionalProperties: false },
    }, additionalProperties: false },
  }, required: ['daemonConfig'], additionalProperties: false }] },
  // Derived from the oneOf above, Mode would be a raw JSON box and Daemon settings would be asked even for rootless,
  // which shares no daemon settings; group access (and saved inputs without a mode) still asks for them.
  inputHints: { fields: [
    { path: 'mode', title: { key: 'bundledPlugins.machineRecipes.text.access', fallback: 'Access' }, widget: 'select', defaultValue: 'rootless',
      description: { key: 'bundledPlugins.machineRecipes.text.rootlessIsRecommendedDockerGroupAccessIs', fallback: 'Rootless is recommended. Docker group access is compatible but close to administrator power.' },
      options: [{ value: 'rootless', label: { key: 'bundledPlugins.machineRecipes.text.rootlessRecommended', fallback: 'Rootless (recommended)' } }, { value: 'group', label: { key: 'bundledPlugins.machineRecipes.text.dockerGroup', fallback: 'Docker group' } }] },
    { path: 'daemonConfig', title: { key: 'bundledPlugins.machineRecipes.text.daemonSettings', fallback: 'Daemon settings' }, widget: 'json', required: true,
      description: { key: 'bundledPlugins.machineRecipes.text.reviewedDaemonJsonSettingsToMergeEnter', fallback: 'Reviewed daemon.json settings to merge. Enter {} to keep the current ones.' },
      visibleWhen: { op: 'not', predicate: { op: 'eq', path: 'mode', value: 'rootless' } } },
  ] },
  checks: [
    commandCheck('supported-distro', 'grep', ['-Eq', '^ID="?(ubuntu|debian)"?$', '/etc/os-release']),
    commandCheck('ubuntu-family', 'grep', ['-Eq', '^ID="?ubuntu"?$', '/etc/os-release'], [1]),
    dockerEnginePresenceCheck,
  ],
  steps: [...distroPackages('ubuntu'), ...distroPackages('debian'),
    ...createDockerEngineSetupSteps({ distribution: 'ubuntu', daemonUsername: { kind: 'targetFact', fact: 'daemon.username' }, enginePresent: false,
      daemonConfig: { kind: 'input', path: 'daemonConfig' } })
      .filter(step => step.kind !== 'package')
      .map(step => ({ ...step, when: [
        { checkId: 'supported-distro', status: ['satisfied' as const] },
        { input: { op: 'not' as const, predicate: { op: 'eq' as const, path: 'mode', value: 'rootless' } } },
      ] })),
    ...createDockerEngineSetupSteps({ distribution: 'ubuntu', daemonUsername: { kind: 'targetFact', fact: 'daemon.username' },
      enginePresent: true, mode: 'rootless' }).map(step => ({ ...step, when: [
        { checkId: 'supported-distro', status: ['satisfied' as const] },
        { input: { op: 'eq' as const, path: 'mode', value: 'rootless' } },
      ] })),
  ],
};
