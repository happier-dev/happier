import { isPluginUiHostApiVersionCompatibleV1 } from './hostApiVersion.js';
import { readMissingPluginUiHostModulesV1 } from './hostModuleAdmission.js';

export * from './hostApiVersion.js';

/**
 * Current-host admission of an executable artifact: its Host API range, and
 * every module it left external for the host (`executable.hostModules`). An
 * artifact built against newer host-provided Protocol subpaths is refused here
 * instead of failing inside evaluation.
 */
export function isPluginUiExecutableArtifactHostCompatibleV1(artifact: Readonly<{
  hostUiApiRange: string;
  executable: Readonly<{ hostModules?: readonly string[] }>;
}>): boolean {
  return isPluginUiHostApiVersionCompatibleV1(artifact.hostUiApiRange)
    && readMissingPluginUiHostModulesV1(artifact.executable.hostModules).length === 0;
}
